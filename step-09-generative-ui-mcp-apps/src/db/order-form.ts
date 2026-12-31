import type { TenantDb } from "./client.ts";

/** What the order form needs: whom the company sells to, what it sells, and what the user has said so far. */

export interface Wanted {
	/** A customer's name or part of it, also with their city behind it, or their email. */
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

/** Only the letters and digits, in small letters with single spaces: "Al-Noor Traders (Lahore)" is "al noor traders lahore". */
export const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

// The same in SQL. It only decides who comes first below: theOne does the choosing.
const plainSql = (text: string) => `btrim(regexp_replace(lower(${text}), '[^[:alnum:]]+', ' ', 'g'))`;

// $2 what the user named, in small letters, and $3 the same as plain words. Those
// come first, so that the limit can't cut them off: exact names, then names that
// it is a part of or that have all its words, then all others.
const CUSTOMERS_SQL = `
	SELECT name, city, email, count(*) OVER (PARTITION BY lower(name)) > 1 AS shares_name, count(*) OVER ()::int AS total
	  FROM public.customers
	 WHERE org_id = $1
	 ORDER BY (lower(name) = ANY ($2::text[]) OR lower(email) = ANY ($2::text[])) DESC,
	          EXISTS (SELECT 1 FROM unnest($3::text[]) AS asked
	                   WHERE strpos(${plainSql("name")}, asked) > 0
	                      OR string_to_array(asked, ' ') <@ string_to_array(${plainSql("name || ' ' || city")}, ' ')) DESC,
	          lower(name), email
	 LIMIT $4`;

const PRODUCTS_SQL = `
	SELECT name, list_price::float8 AS price, count(*) OVER ()::int AS total
	  FROM public.products
	 WHERE org_id = $1
	 ORDER BY lower(name) = ANY ($2::text[]) DESC,
	          EXISTS (SELECT 1 FROM unnest($3::text[]) AS asked WHERE strpos(${plainSql("name")}, asked) > 0) DESC,
	          lower(name), name
	 LIMIT $4`;

/**
 * The one row that these words mean. None when several fit equally well: then the
 * user has to say which. A model often writes a customer the way it saw them
 * listed, with the city: "City Mart (Lahore)" or "City Mart, Lahore".
 */
export function theOne<Row extends { name: string; city?: string; email?: string }>(rows: Row[], asked: string): Row | null {
	const small = asked.toLowerCase();
	const words = plain(asked);
	// Nothing but signs, which would be a part of every name.
	if (words === "") return null;
	const withoutCity = ({ city }: Row) => (city && words.endsWith(` ${plain(city)}`) ? words.slice(0, -plain(city).length).trim() : words);
	const fits: ((row: Row) => boolean)[] = [
		// Two products may differ only in capitals; then the exact spelling decides.
		(row) => row.name === asked,
		(row) => row.name.toLowerCase() === small || row.email?.toLowerCase() === small,
		(row) => plain(row.name) === words,
		(row) => plain(row.name) === withoutCity(row),
		(row) => plain(row.name).includes(words),
		(row) => plain(row.name).includes(withoutCity(row)),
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
	const askedFor = wanted.customer === undefined ? [] : [wanted.customer];
	const customers = await db.companyQuery<{ name: string; city: string; email: string; shares_name: boolean; total: number }>(CUSTOMERS_SQL, [
		small(askedFor),
		askedFor.map(plain),
		LISTED,
	]);
	const products = await db.companyQuery<{ name: string; price: number; total: number }>(PRODUCTS_SQL, [
		small(wanted.products),
		wanted.products.map(plain),
		LISTED,
	]);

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
