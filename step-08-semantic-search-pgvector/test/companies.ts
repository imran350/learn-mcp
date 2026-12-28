import { env } from "cloudflare:workers";
import { Client } from "pg";
import { seedCompany } from "../db/seed.ts";
import { forTenant, type TenantDb, type TenantOptions } from "../src/db/client.ts";
import { type Connection, connectNewUser } from "./helpers.ts";

// Three signed-in companies that share the same tables:
//   A has a copy of the demo data (as the demo company does too);
//   B has two orders made by hand, every name marked "B-only";
//   C has nothing.
export const B = "B-only";

/** Runs queries as a shared-tier company. forTenant() has no default route, so tests must name one too. */
export const forShared = <T>(ctx: { orgId: string }, run: (db: TenantDb) => Promise<T>, options?: TenantOptions): Promise<T> =>
	forTenant({ orgId: ctx.orgId, tier: "shared", binding: null }, run, options);

/** Company B's data, every name marked: two orders, one of them squeezed into one row of the sheet. */
export async function addMarkedCompany(client: Client, orgId: string, B: string): Promise<void> {
	const id = async (sql: string, params: unknown[]) => (await client.query(sql, [orgId, ...params])).rows[0]?.id as string;
	const customer = "INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, $2, $3, $4) RETURNING customer_id AS id";
	const product = "INSERT INTO public.products (org_id, category_id, name, list_price) VALUES ($1, $2, $3, $4) RETURNING product_id AS id";
	const order = "INSERT INTO public.orders (org_id, customer_id, order_no, order_date) VALUES ($1, $2, $3, $4) RETURNING order_id AS id";
	const line = "INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5, $6)";

	const shop = await id(customer, [`${B} Shop`, "shop@b.example", `${B} Quetta`]);
	const mart = await id(customer, [`${B} Mart`, "mart@b.example", `${B} Sialkot`]);
	const tools = await id("INSERT INTO public.categories (org_id, name) VALUES ($1, $2) RETURNING category_id AS id", [`${B} Tools`]);
	const drill = await id(product, [tools, `${B} Drill`, 1000]);
	const saw = await id(product, [tools, `${B} Saw`, 500]);
	await id(product, [tools, `${B} Unsold`, 50]);
	const first = await id(order, [shop, `${B}-1`, "2026-03-10"]);
	const second = await id(order, [mart, `${B}-2`, "2026-04-15"]);
	await id(line, [first, 1, drill, 2, 900]);
	await id(line, [first, 2, saw, 1, 500]);
	await id(line, [second, 1, drill, 1, 1000]);

	const sheet = `INSERT INTO staging.flat_sales (org_id, row_no, order_no, line_no, order_date, customer_name, customer_email, customer_city,
	               product_name, product_category, quantity, unit_price) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10, $11)`;
	await id(sheet, [1, `${B}-1`, "2026-03-10", `${B} Shop`, "shop@b.example", `${B} Quetta`, `${B} Drill; ${B} Saw`, `${B} Tools; ${B} Tools`, "2; 1", "900.00; 500.00"]);
	await id(sheet, [2, `${B}-2`, "2026-04-15", `${B} Mart`, "mart@b.example", `${B} Sialkot`, `${B} Drill`, `${B} Tools`, "1", "1000.00"]);
}

/**
 * Runs as this test branch's owner. On Neon that role has BYPASSRLS, so it sees
 * every company's rows: that makes it the judge of what is really there.
 */
export async function asOwner<T>(run: (client: Client) => Promise<T>, database: "shared" | "enterprise" = "shared"): Promise<T> {
	const client = new Client({ connectionString: database === "shared" ? env.TEST_OWNER_DATABASE_URL : env.TEST_ENTERPRISE_OWNER_DATABASE_URL });
	// Closing the socket can emit an "error" event. A query that really fails still rejects.
	client.on("error", () => {});
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

export async function threeCompanies(): Promise<{ a: Connection; b: Connection; c: Connection }> {
	const a = await connectNewUser();
	const b = await connectNewUser();
	const c = await connectNewUser();
	await asOwner(async (client) => {
		await client.query("BEGIN");
		await seedCompany(client, a.orgId);
		await addMarkedCompany(client, b.orgId, B);
		await client.query("COMMIT");
	});
	return { a, b, c };
}
