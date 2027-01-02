import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { SqlClient } from "../db/migrate.ts";
import { seedCompany } from "../db/seed.ts";
import { forTenant, type TenantDb, type TenantOptions } from "../src/db/client.ts";
import { chooseEmbedder, toVector } from "../src/search/embeddings.ts";
import { type Connection, connectNewUser } from "./helpers.ts";
import { partOfTest } from "./on-its-own.ts";

// Three signed-in companies that share the same tables:
//   A has a copy of the demo data (as the demo company does too);
//   B has two orders made by hand, every name marked "B-only";
//   C has nothing.
export const B = "B-only";

/** The ID of the policy document that only the company with this marker has. */
export const returnsOf = (marker: string): string => `${marker.toLowerCase()}-returns`;

/** The one product term in the playbook of the company with this marker. */
export const termOf = (marker: string): string => `${marker} Drill: sold without its case.`;

/** Runs queries as a shared-tier company. forTenant() has no default route, so tests must name one too. */
export const forShared = <T>(ctx: { orgId: string }, run: (db: TenantDb) => Promise<T>, options?: TenantOptions): Promise<T> =>
	partOfTest(() => forTenant({ orgId: ctx.orgId, tier: "shared", binding: null }, run, options));

// The embedder the server uses in these tests: it gives texts with the same words
// nearly the same embedding, and asks no model.
const embedder = chooseEmbedder("test", () => Promise.reject(new Error("The test embedder asks no model.")));

/** The test embedder's embeddings, as Postgres reads them. */
export const embeddingsOf = async (texts: string[]): Promise<string[]> => (await embedder.embed(texts)).map(toVector);

/** A policy document with one rule per line, ready to be searched. */
export async function addPolicy(client: SqlClient, orgId: string, documentId: string, rules: string[]): Promise<void> {
	await client.query("INSERT INTO public.policy_documents (org_id, document_id, title) VALUES ($1, $2, $2)", [orgId, documentId]);
	await client.query(
		`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
		 SELECT $1, $2, line, content, embedding::vector, $5 FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS rule (content, embedding, line)`,
		[orgId, documentId, rules, await embeddingsOf(rules), embedder.model],
	);
}

/** Embeds every description a company's products have, as `npm run embed` does. */
export async function embedProducts(client: SqlClient, orgId: string): Promise<void> {
	const { rows } = await client.query("SELECT product_id, description FROM public.products WHERE org_id = $1 AND description IS NOT NULL", [orgId]);
	await client.query(
		`UPDATE public.products AS p SET description_embedding = e.embedding::vector, description_embedding_model = $4
		   FROM unnest($2::bigint[], $3::text[]) AS e (product_id, embedding) WHERE p.org_id = $1 AND p.product_id = e.product_id`,
		[orgId, rows.map((r) => r.product_id), await embeddingsOf(rows.map((r) => String(r.description))), embedder.model],
	);
}

/**
 * Company B's data, every name marked: two orders, one of them squeezed into one
 * row of the sheet, two policies and a playbook. Every company has the ID "discounts", as
 * they would in real life; only this company has the other one. The policies and
 * the product descriptions can be searched by meaning.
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
	await embedProducts(client, orgId);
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
	await client.query("INSERT INTO public.company_playbook (org_id, monthly_target, product_terms, sign_off_steps) VALUES ($1, 5000, $2, $3)", [orgId, [termOf(B)], [`${B} asks its owner about every discount.`]]);
}

/**
 * Runs as this test branch's owner. On Neon that role has BYPASSRLS, so it sees
 * every company's rows: that makes it the judge of what is really there.
 */
export function asOwner<T>(run: (client: Client) => Promise<T>, database: "shared" | "enterprise" = "shared"): Promise<T> {
	return partOfTest(async () => {
		const client = new Client({ connectionString: database === "shared" ? env.TEST_OWNER_DATABASE_URL : env.TEST_ENTERPRISE_OWNER_DATABASE_URL });
		// Closing the socket can emit an "error" event. A query that really fails still rejects.
		client.on("error", () => {});
		await client.connect();
		try {
			return await run(client);
		} finally {
			await client.end();
		}
	});
}

export async function threeCompanies(): Promise<{ a: Connection; b: Connection; c: Connection }> {
	const a = await connectNewUser();
	const b = await connectNewUser();
	const c = await connectNewUser();
	await asOwner(async (client) => {
		await client.query("BEGIN");
		await seedCompany(client, a.orgId);
		await embedProducts(client, a.orgId);
		await addMarkedCompany(client, b.orgId, B);
		await client.query("COMMIT");
	});
	return { a, b, c };
}
