import { DEMO_ORG, setCompany } from "./company.ts";
import type { SqlClient } from "./migrate.ts";

/**
 * Copies the demo company's sample sales into another company, so a real
 * signed-in account has something to ask about.
 *
 * Row-level security lets a transaction see one company at a time, so this
 * works in two halves: as the demo company, read the data into temporary
 * tables; then, as the new company, insert it from there.
 *
 * IDs are not copied: Postgres gives the new rows their own, and each link is
 * rebuilt through a natural key (email, name, order number). The caller runs
 * this inside a transaction, so a company gets all of the data or none.
 *
 * Product descriptions are copied, but not their embeddings. Policies aren't
 * copied at all: they are each company's own.
 */

// The same shape as src/tenant/names.ts and the CHECK on customers.org_id.
const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;

const TABLES = ["staging.flat_sales", "public.customers", "public.categories", "public.products", "public.orders", "public.order_items"] as const;

// CREATE TABLE AS can't take a $1, so these filter on the company that
// setCompany() set, the same expression the policies use. The filter stays
// even though the policies add it: Neon's owner role skips them.
const MINE = "current_setting('app.tenant_id', true)";
const SHEET_COLUMNS = `row_no, order_no, line_no, order_date, customer_name, customer_email, customer_city,
	product_name, product_category, quantity, unit_price`;

/** Run as the demo company: temporary table name, and what goes in it. */
const READ: Record<string, string> = {
	// The flat sheet too, so compare_designs can compare both designs.
	seed_sheet: `SELECT ${SHEET_COLUMNS} FROM staging.flat_sales WHERE org_id = ${MINE}`,
	seed_customers: `SELECT name, email, city FROM public.customers WHERE org_id = ${MINE}`,
	seed_categories: `SELECT name FROM public.categories WHERE org_id = ${MINE}`,
	seed_products: `SELECT p.name, g.name AS category, p.list_price, p.description
	                  FROM public.products p JOIN public.categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
	                 WHERE p.org_id = ${MINE}`,
	seed_orders: `SELECT o.order_no, o.order_date, c.email
	                FROM public.orders o JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
	               WHERE o.org_id = ${MINE}`,
	seed_items: `SELECT o.order_no, i.line_no, p.name AS product, i.quantity, i.unit_price
	               FROM public.order_items i
	               JOIN public.orders o   ON o.org_id = i.org_id AND o.order_id = i.order_id
	               JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
	              WHERE i.org_id = ${MINE}`,
};

/** Run as the new company, which is $1. */
const WRITE: string[] = [
	`INSERT INTO staging.flat_sales (org_id, ${SHEET_COLUMNS}) SELECT $1, ${SHEET_COLUMNS} FROM pg_temp.seed_sheet`,
	"INSERT INTO public.customers (org_id, name, email, city) SELECT $1, name, email, city FROM pg_temp.seed_customers ORDER BY name",
	"INSERT INTO public.categories (org_id, name) SELECT $1, name FROM pg_temp.seed_categories ORDER BY name",
	`INSERT INTO public.products (org_id, category_id, name, list_price, description)
	 SELECT $1, g.category_id, s.name, s.list_price, s.description
	   FROM pg_temp.seed_products s JOIN public.categories g ON g.org_id = $1 AND g.name = s.category ORDER BY s.name`,
	`INSERT INTO public.orders (org_id, customer_id, order_no, order_date)
	 SELECT $1, c.customer_id, s.order_no, s.order_date
	   FROM pg_temp.seed_orders s JOIN public.customers c ON c.org_id = $1 AND c.email = s.email ORDER BY s.order_date, s.order_no`,
	`INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
	 SELECT $1, o.order_id, s.line_no, p.product_id, s.quantity, s.unit_price
	   FROM pg_temp.seed_items s
	   JOIN public.orders o   ON o.org_id = $1 AND o.order_no = s.order_no
	   JOIN public.products p ON p.org_id = $1 AND p.name = s.product`,
];

/** Rows in each table for one company. Leaves the transaction set to that company. */
export async function countRows(client: SqlClient, orgId: string): Promise<Record<string, number>> {
	await setCompany(client, orgId);
	const counts: Record<string, number> = {};
	for (const table of TABLES) {
		// `table` comes from the fixed list above, never from input.
		const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
		counts[table.replace("public.", "")] = Number(rows[0]?.n);
	}
	return counts;
}

/** Copies the demo data. Returns false, changing nothing, if the company already has data. */
export async function seedCompany(client: SqlClient, orgId: string): Promise<boolean> {
	if (!ORG_ID.test(orgId)) throw new Error("That isn't a company ID. Use the companyId that who_am_i returns.");
	if (orgId === DEMO_ORG) throw new Error("The demo company already has the sample data.");
	const existing = await countRows(client, orgId);
	if (Object.values(existing).some((n) => n > 0)) return false;

	await setCompany(client, DEMO_ORG);
	for (const [name, sql] of Object.entries(READ)) await client.query(`CREATE TEMPORARY TABLE ${name} ON COMMIT DROP AS ${sql}`);
	await setCompany(client, orgId);
	for (const sql of WRITE) await client.query(sql, [orgId]);
	// Now, not at COMMIT, so one transaction can seed a second company too.
	await client.query(`DROP TABLE ${Object.keys(READ).map((name) => `pg_temp.${name}`).join(", ")}`);
	return true;
}
