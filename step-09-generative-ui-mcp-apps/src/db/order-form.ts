import type { TenantDb } from "./client.ts";

/** What the order form needs: whom the company sells to, what it sells, and what the user has said so far. */

export interface Wanted {
	/** A customer's name, part of it, or their email. */
	customer?: string;
	/** Products by name, or part of it. */
	products: string[];
}

export type FormCustomer = {
	name: string;
	city: string;
	/** Only for customers who share their name. The others' addresses stay in the database. */
	email: string | null;
};
export type FormProduct = { name: string; price: number };

export interface OrderFormData {
	customers: FormCustomer[];
	products: FormProduct[];
	/** How many more there are than the lists hold. */
	customersNotListed: number;
	productsNotListed: number;
	/** The one customer the user means. Null when they named none, or it isn't clear. */
	customer: FormCustomer | null;
	/** The same for each product they named, in their order. */
	named: (FormProduct | null)[];
}

/** The most of each in the form. The answer goes to the page and to the model, so it has to stay small. */
export const LISTED = 100;

// $2 what the user named, in small letters. Those come first, so that the limit
// can't cut them off: exact names, then names it is a part of, then all others.
const CUSTOMERS_SQL = `
	SELECT name, city, email, count(*) OVER (PARTITION BY lower(name)) > 1 AS shares_name, count(*) OVER ()::int AS total
	  FROM public.customers
	 WHERE org_id = $1
	 ORDER BY (lower(name) = ANY ($2::text[]) OR lower(email) = ANY ($2::text[])) DESC,
	          EXISTS (SELECT 1 FROM unnest($2::text[]) AS asked WHERE strpos(lower(name), asked) > 0) DESC,
	          lower(name), email
	 LIMIT $3`;

const PRODUCTS_SQL = `
	SELECT name, list_price::float8 AS price, count(*) OVER ()::int AS total
	  FROM public.products
	 WHERE org_id = $1
	 ORDER BY lower(name) = ANY ($2::text[]) DESC,
	          EXISTS (SELECT 1 FROM unnest($2::text[]) AS asked WHERE strpos(lower(name), asked) > 0) DESC,
	          lower(name), name
	 LIMIT $3`;

/** The one row that these words mean. None when several fit equally well: then the user has to say which. */
export function theOne<Row extends { name: string; email?: string }>(rows: Row[], asked: string): Row | null {
	const words = asked.toLowerCase();
	const fits: ((row: Row) => boolean)[] = [
		// Two products may differ only in capitals; then the exact spelling decides.
		(row) => row.name === asked,
		(row) => row.name.toLowerCase() === words || row.email?.toLowerCase() === words,
		(row) => row.name.toLowerCase().includes(words),
	];
	for (const fit of fits) {
		const found = rows.filter(fit);
		if (found.length > 0) return found.length === 1 ? (found[0] ?? null) : null;
	}
	return null;
}

type Listed = { name: string; email?: string | null };
/** Always the same order, whatever the user named. Customers who share a name go by their email. */
const byName = (a: Listed, b: Listed) => a.name.localeCompare(b.name) || (a.email ?? "").localeCompare(b.email ?? "");

export async function orderFormData(db: TenantDb, wanted: Wanted): Promise<OrderFormData> {
	const small = (names: string[]) => names.map((name) => name.toLowerCase());
	const customers = await db.companyQuery<{ name: string; city: string; email: string; shares_name: boolean; total: number }>(CUSTOMERS_SQL, [
		small(wanted.customer === undefined ? [] : [wanted.customer]),
		LISTED,
	]);
	const products = await db.companyQuery<{ name: string; price: number; total: number }>(PRODUCTS_SQL, [small(wanted.products), LISTED]);

	const shown = (row: (typeof customers)[number]): FormCustomer => ({ name: row.name, city: row.city, email: row.shares_name ? row.email : null });
	const priced = ({ name, price }: FormProduct): FormProduct => ({ name, price });
	const customer = wanted.customer === undefined ? null : theOne(customers, wanted.customer);
	return {
		customers: customers.map(shown).sort(byName),
		products: products.map(priced).sort(byName),
		customersNotListed: (customers[0]?.total ?? 0) - customers.length,
		productsNotListed: (products[0]?.total ?? 0) - products.length,
		customer: customer && shown(customer),
		named: wanted.products.map((name) => {
			const product = theOne(products, name);
			return product && priced(product);
		}),
	};
}
