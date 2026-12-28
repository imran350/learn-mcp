import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { SqlClient } from "../db/migrate.ts";
import { seedCompany } from "../db/seed.ts";
import { forTenant, type TenantDb, type TenantOptions } from "../src/db/client.ts";
import { type Connection, connectNewUser } from "./helpers.ts";

// Three signed-in companies that share the same tables:
//   A has a copy of the demo data (as the demo company does too);
//   B has two orders made by hand, every name marked "B-only";
//   C has nothing.
export const B = "B-only";

/** The ID of the policy document that only the company with this marker has. */
export const returnsOf = (marker: string): string => `${marker.toLowerCase()}-returns`;

/** Runs queries as a shared-tier company. forTenant() has no default route, so tests must name one too. */
export const forShared = <T>(ctx: { orgId: string }, run: (db: TenantDb) => Promise<T>, options?: TenantOptions): Promise<T> =>
	forTenant({ orgId: ctx.orgId, tier: "shared", binding: null }, run, options);

/** An embedding made by hand, as Postgres reads one: 1,024 numbers, all 0 except the ones given by position. */
export const madeUpEmbedding = (numbers: Record<number, number>): string => `[${Array.from({ length: 1024 }, (_, i) => numbers[i] ?? 0).join(",")}]`;

/** A policy document with one rule per line. Rule 1's embedding points along the first number, rule 2's along the second, and so on. */
export async function addPolicy(client: SqlClient, orgId: string, documentId: string, rules: string[]): Promise<void> {
	await client.query("INSERT INTO public.policy_documents (org_id, document_id, title) VALUES ($1, $2, $2)", [orgId, documentId]);
	for (const [i, rule] of rules.entries()) {
		await client.query("INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, $3, $4, $5, 'made-up')", [
			orgId, documentId, i + 1, rule, madeUpEmbedding({ [i]: 1 }),
		]);
	}
}

/**
 * Company B's data, every name marked: two orders, one of them squeezed into one
 * row of the sheet, and two policies. Every company has the ID "discounts", as
 * they would in real life; only this company has the other one.
 */
export async function addMarkedCompany(client: Client, orgId: string, B: string): Promise<void> {
	const id = async (sql: string, params: unknown[]) => (await client.query(sql, [orgId, ...params])).rows[0]?.id as string;
	const customer = "INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, $2, $3, $4) RETURNING customer_id AS id";
	const product = "INSERT INTO public.products (org_id, category_id, name, list_price, description) VALUES ($1, $2, $3, $4, $3 || ' is for a job.') RETURNING product_id AS id";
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

	await addPolicy(client, orgId, "discounts", [`1. ${B} gives new customers 5% off.`, `2. ${B} never adds two discounts together.`]);
	await addPolicy(client, orgId, returnsOf(B), [`1. ${B} takes unopened goods back for 14 days.`]);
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
