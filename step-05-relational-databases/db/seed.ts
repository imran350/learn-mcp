import type { SqlClient } from "./migrate.ts";

/**
 * Copies the demo company's sample sales into another company, so a real
 * signed-in account has something to ask about.
 *
 * IDs are not copied: Postgres gives the new rows their own, and each link is
 * rebuilt through a natural key (email, name, order number). The caller runs
 * this inside a transaction, so a company gets all of the data or none.
 */

export const DEMO_ORG = "demo";

// The same shape as src/tenant.ts and the CHECK on customers.org_id.
const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;

// $1 is the demo company, $2 the company receiving the copy.
const COPY_STEPS: { table: string; sql: string }[] = [
	{
		// The flat sheet too, so compare_designs can compare both designs.
		table: "staging.flat_sales",
		sql: `INSERT INTO staging.flat_sales
		        (org_id, row_no, order_no, line_no, order_date, customer_name, customer_email, customer_city,
		         product_name, product_category, quantity, unit_price)
		      SELECT $2, row_no, order_no, line_no, order_date, customer_name, customer_email, customer_city,
		             product_name, product_category, quantity, unit_price
		        FROM staging.flat_sales WHERE org_id = $1`,
	},
	{
		table: "customers",
		sql: `INSERT INTO public.customers (org_id, name, email, city)
		      SELECT $2, name, email, city FROM public.customers WHERE org_id = $1 ORDER BY customer_id`,
	},
	{
		table: "categories",
		sql: `INSERT INTO public.categories (org_id, name)
		      SELECT $2, name FROM public.categories WHERE org_id = $1 ORDER BY category_id`,
	},
	{
		table: "products",
		sql: `INSERT INTO public.products (org_id, category_id, name, list_price)
		      SELECT $2, mine.category_id, p.name, p.list_price
		        FROM public.products p
		        JOIN public.categories theirs ON theirs.org_id = p.org_id AND theirs.category_id = p.category_id
		        JOIN public.categories mine ON mine.org_id = $2 AND mine.name = theirs.name
		       WHERE p.org_id = $1 ORDER BY p.product_id`,
	},
	{
		table: "orders",
		sql: `INSERT INTO public.orders (org_id, customer_id, order_no, order_date)
		      SELECT $2, mine.customer_id, o.order_no, o.order_date
		        FROM public.orders o
		        JOIN public.customers theirs ON theirs.org_id = o.org_id AND theirs.customer_id = o.customer_id
		        JOIN public.customers mine ON mine.org_id = $2 AND mine.email = theirs.email
		       WHERE o.org_id = $1 ORDER BY o.order_id`,
	},
	{
		table: "order_items",
		sql: `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
		      SELECT $2, my_order.order_id, i.line_no, my_product.product_id, i.quantity, i.unit_price
		        FROM public.order_items i
		        JOIN public.orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
		        JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
		        JOIN public.orders my_order ON my_order.org_id = $2 AND my_order.order_no = o.order_no
		        JOIN public.products my_product ON my_product.org_id = $2 AND my_product.name = p.name
		       WHERE i.org_id = $1`,
	},
];

/** Rows in each table for one company. */
export async function countRows(client: SqlClient, orgId: string): Promise<Record<string, number>> {
	const counts: Record<string, number> = {};
	for (const { table } of COPY_STEPS) {
		// `table` comes from the fixed list above, never from input.
		const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
		counts[table] = Number(rows[0]?.n);
	}
	return counts;
}

/** Copies the demo data. Returns false, changing nothing, if the company already has data. */
export async function seedCompany(client: SqlClient, orgId: string): Promise<boolean> {
	if (!ORG_ID.test(orgId)) throw new Error("That isn't a company ID. Use the companyId that who_am_i returns.");
	if (orgId === DEMO_ORG) throw new Error("The demo company already has the sample data.");
	const existing = await countRows(client, orgId);
	if (Object.values(existing).some((n) => n > 0)) return false;
	for (const { sql } of COPY_STEPS) await client.query(sql, [DEMO_ORG, orgId]);
	return true;
}
