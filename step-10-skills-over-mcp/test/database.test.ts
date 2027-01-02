/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Migration, orderMigrations, runMigrations } from "../db/migrate.ts";
import { countRows, seedCompany } from "../db/seed.ts";
import type { ForCaller } from "../src/db/client.ts";
import { chooseEmbedder, DIMENSIONS, TEST_MODEL, toVector } from "../src/search/embeddings.ts";
import { type EmbeddedPolicy, replacePolicy } from "../src/search/policy-documents.ts";
import { searchPolicies } from "../src/search/search.ts";
import { addPolicy, asOwner, forShared } from "./companies.ts";

// These run against this test run's own Neon branch (test/global-setup.ts),
// already migrated, so they exercise real Postgres, not a mock.

const SLOW = { timeout: 30_000 };

// The same SQL files the runner applies, bundled into the test.
const FILES = import.meta.glob<string>("../db/migrations/*.sql", { query: "?raw", import: "default", eager: true });
const MIGRATIONS: Migration[] = Object.entries(FILES).map(([path, sql]) => ({ name: path.split("/").at(-1) ?? path, sql }));

/** The company the current transaction is set to; null or "" means none. */
const COMPANY = "SELECT current_setting('app.tenant_id', true) AS company";

describe("the Worker's database connection", () => {
	it("connects as stockroom_connector, set to the caller's company", SLOW, async () => {
		const seen = await forShared({ orgId: "org-a" }, async (db) => {
			const [row] = await db.catalogQuery<{ who: string; company: string }>(
				"SELECT current_user AS who, current_setting('app.tenant_id', true) AS company",
			);
			return { ...row, orgId: db.orgId };
		});
		expect(seen).toEqual({ who: "stockroom_connector", company: "org-a", orgId: "org-a" });
	});

	it("keeps each call's company to its own transaction, even with many calls at once", SLOW, async () => {
		const companies = Array.from({ length: 20 }, (_, i) => `org-${i}`);
		const seen = await Promise.all(
			companies.map((orgId) =>
				forShared({ orgId }, async (db) => {
					await db.catalogQuery("SELECT pg_sleep(0.05)");
					return (await db.catalogQuery<{ company: string }>(COMPANY))[0]?.company;
				}),
			),
		);
		expect(seen).toEqual(companies);
	});

	it("leaves no company set once a transaction ends", SLOW, async () => {
		// One connection, used directly, so the check is on the very same session.
		await asOwner(async (client) => {
			await client.query("BEGIN");
			await client.query("SELECT set_config('app.tenant_id', $1, true)", ["org-a"]);
			expect((await client.query(COMPANY)).rows[0]?.company).toBe("org-a");
			await client.query("COMMIT");
			// Postgres leaves "" (not null) behind after a transaction-only setting.
			expect((await client.query(COMPANY)).rows[0]?.company || null).toBeNull();
		});
	});

	it("refuses writes in a read call, and undoes a write call that fails", SLOW, async () => {
		const addOrder = `INSERT INTO public.orders (org_id, customer_id, order_no, order_date)
			SELECT org_id, customer_id, 'ROLLBACK-1', '2026-01-01' FROM public.customers WHERE org_id = $1 LIMIT 1 RETURNING order_no`;
		await expect(forShared({ orgId: "demo" }, (db) => db.companyQuery(addOrder))).rejects.toThrow(/read-only transaction/);

		const failing = forShared(
			{ orgId: "demo" },
			async (db) => {
				expect(await db.companyQuery(addOrder)).toEqual([{ order_no: "ROLLBACK-1" }]);
				throw new Error("stop here");
			},
			{ write: true },
		);
		await expect(failing).rejects.toThrow("stop here");
		const left = await forShared({ orgId: "demo" }, (db) =>
			db.companyQuery("SELECT 1 FROM public.orders WHERE org_id = $1 AND order_no = 'ROLLBACK-1'"),
		);
		expect(left).toEqual([]);
	});

	it("stops a query that runs too long", SLOW, async () => {
		await expect(forShared({ orgId: "org-a" }, (db) => db.catalogQuery("SELECT pg_sleep(8)"))).rejects.toMatchObject({ code: "57014" });
	});
});

describe("the log line for a dropped connection", () => {
	afterEach(() => vi.restoreAllMocks());
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	it("isn't written when a call ends normally, or fails and is undone", SLOW, async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await forShared({ orgId: "org-a" }, (db) => db.catalogQuery("SELECT 1"));
		await expect(forShared({ orgId: "org-a" }, () => Promise.reject(new Error("stop here")))).rejects.toThrow("stop here");
		// Closing our own socket raises an error a few milliseconds after the call has returned.
		await wait(500);
		expect(log.mock.calls).toEqual([]);
	});

	it("is written, with the company and Postgres's code only, when the connection really drops", SLOW, async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const dropped = forShared({ orgId: "org-a" }, async (db) => {
			const [row] = await db.catalogQuery<{ pid: number }>("SELECT pg_backend_pid() AS pid");
			// A second connection, with the same role, ends the first one between two of its queries.
			await forShared({ orgId: "org-b" }, (other) => other.catalogQuery("SELECT pg_terminate_backend($1)", [row?.pid]));
			await vi.waitFor(() => expect(log).toHaveBeenCalled(), { timeout: 5_000 });
			return db.catalogQuery("SELECT 1");
		});
		await expect(dropped).rejects.toThrow(/not queryable/);
		// 57P01: Postgres ended the connection.
		expect(log).toHaveBeenCalledWith("Database connection dropped", { company: "org:org-a", code: "57P01" });
	});
});

describe("the connector role's rights", () => {
	it("can't skip row-level security, or manage roles and databases", SLOW, async () => {
		const { rows } = await asOwner((client) =>
			client.query(
				`SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
				        EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid) AS in_another_role
				   FROM pg_roles r WHERE rolname = 'stockroom_connector'`,
			),
		);
		expect(rows).toEqual([
			{ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false, in_another_role: false },
		]);
	});

	// Read from Postgres for every table there is, so a grant added by mistake
	// on any table, now or later, fails here.
	it("has exactly the table rights the tools need", SLOW, async () => {
		const { rows } = await asOwner((client) =>
			client.query(
				`SELECT n.nspname || '.' || c.relname AS name, string_agg(p.privilege, ' ' ORDER BY p.privilege) AS rights
				   FROM pg_class c
				   JOIN pg_namespace n ON n.oid = c.relnamespace
				  CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p (privilege)
				  WHERE n.nspname IN ('public', 'staging') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
				    AND has_table_privilege('stockroom_connector', c.oid, p.privilege)
				  GROUP BY 1 ORDER BY 1`,
			),
		);
		expect(rows).toEqual([
			{ name: "public.categories", rights: "SELECT" },
			{ name: "public.company_playbook", rights: "INSERT SELECT UPDATE" },
			{ name: "public.company_settings", rights: "INSERT SELECT UPDATE" },
			{ name: "public.customers", rights: "SELECT" },
			{ name: "public.order_items", rights: "INSERT SELECT" },
			{ name: "public.orders", rights: "INSERT SELECT" },
			{ name: "public.policy_documents", rights: "DELETE INSERT SELECT" },
			{ name: "public.policy_passages", rights: "INSERT SELECT" },
			{ name: "public.products", rights: "SELECT" },
			{ name: "public.tenants", rights: "SELECT" },
			{ name: "staging.flat_sales", rights: "SELECT" },
		]);
	});

	// Each in its own transaction: after one refusal Postgres ends the transaction.
	it.each([
		["create a table", "CREATE TABLE public.sneaky (id int)"],
		["change a table", "ALTER TABLE public.orders ADD COLUMN sneaky int"],
		["drop a table", "DROP TABLE public.orders"],
		["edit a price", "UPDATE public.products SET list_price = 0"],
		["delete orders", "DELETE FROM public.orders"],
		["empty a table", "TRUNCATE public.order_items"],
		["add a customer", "INSERT INTO public.customers (org_id, name, email, city) VALUES ('org-a', 'A', 'a@b.example', 'C')"],
		["read the migration list", "SELECT * FROM public.schema_migrations"],
		["give its company a tier", "INSERT INTO public.tenants (org_id, tier, binding) VALUES ('org-a', 'enterprise', 'HYPERDRIVE_ENTERPRISE')"],
		["change its company's tier", "UPDATE public.tenants SET tier = 'shared', binding = NULL"],
		["remove its company's tier", "DELETE FROM public.tenants"],
		["remove its company's settings", "DELETE FROM public.company_settings"],
		["remove its company's playbook", "DELETE FROM public.company_playbook"],
		["change a rule's words", "UPDATE public.policy_passages SET content = 'Everything is free.'"],
		["change a rule's embedding", "UPDATE public.policy_passages SET embedding = embedding"],
		["remove one rule from a document", "DELETE FROM public.policy_passages"],
		["rename a policy document", "UPDATE public.policy_documents SET title = 'Other'"],
		["change what a product is for", "UPDATE public.products SET description = 'Other'"],
	])("can't %s", SLOW, async (_what, sql) => {
		await expect(forShared({ orgId: "org-a" }, (db) => db.catalogQuery(sql), { write: true })).rejects.toThrow(/permission denied|must be owner/);
	});

	// The tool refuses these first, with exact limits. This is the table itself.
	it.each([
		["21 product terms", "product_terms", "array_fill('x'::text, ARRAY[21])"],
		["11 sign-off steps", "sign_off_steps", "array_fill('x'::text, ARRAY[11])"],
		["a page of text", "product_terms", "ARRAY[repeat('x', 4001)]"],
		["an empty place in a list", "sign_off_steps", "ARRAY['x', NULL]"],
		["a target of zero", "monthly_target", "0"],
	])("can't save a playbook with %s", SLOW, async (_what, column, value) => {
		const sql = `INSERT INTO public.company_playbook (org_id, ${column}) VALUES ('org-a', ${value})`;
		await expect(forShared({ orgId: "org-a" }, (db) => db.catalogQuery(sql), { write: true })).rejects.toThrow(/violates check constraint/);
	});

	it("replaces stockroom_reader, which can no longer log in or read", SLOW, async () => {
		const { rows } = await asOwner((client) =>
			client.query(
				`SELECT rolcanlogin, has_table_privilege(oid, 'public.orders', 'SELECT') AS orders,
				        has_table_privilege(oid, 'staging.flat_sales', 'SELECT') AS sheet
				   FROM pg_roles WHERE rolname = 'stockroom_reader'`,
			),
		);
		expect(rows).toEqual([{ rolcanlogin: false, orders: false, sheet: false }]);
	});
});

describe("the flat spreadsheet table (0002)", () => {
	it("holds the same 245 demo rows on every branch, readable by the Worker", SLOW, async () => {
		const stats = await forShared({ orgId: "demo" }, async (db) => {
			const [row] = await db.companyQuery<{ total: string; multi: string; orgs: string }>(
				`SELECT count(*) AS total,
				        count(*) FILTER (WHERE product_name LIKE '%;%') AS multi,
				        count(DISTINCT org_id) AS orgs
				   FROM staging.flat_sales WHERE org_id = $1`,
			);
			return row;
		});
		// count() comes back as text: Postgres bigint can be bigger than a JS number.
		expect(stats).toEqual({ total: "245", multi: "4", orgs: "1" });
	});

	it("contains the anomalies the normalization steps fix", SLOW, async () => {
		const conflicts = await forShared({ orgId: "demo" }, (db) =>
			db.companyQuery<{ name: string; values: string }>(
				`SELECT customer_name AS name, string_agg(DISTINCT customer_city, ' / ') AS values
				   FROM staging.flat_sales WHERE org_id = $1
				  GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1
				 UNION ALL
				 SELECT product_name, string_agg(DISTINCT product_category, ' / ')
				   FROM staging.flat_sales WHERE org_id = $1 AND product_name NOT LIKE '%;%'
				  GROUP BY product_name HAVING count(DISTINCT product_category) > 1`,
			),
		);
		expect(conflicts).toEqual([
			{ name: "Al-Noor Traders", values: "Islamabad / Rawalpindi" },
			{ name: "Bubble Wrap Roll 50m", values: "Packaging / Packing" },
		]);
	});

	it("returns dates as the calendar day, not a shifted JS Date", SLOW, async () => {
		const [first] = await forShared({ orgId: "demo" }, (db) =>
			db.companyQuery<{ order_date: unknown }>("SELECT order_date FROM staging.flat_sales WHERE org_id = $1 AND row_no = 1"),
		);
		expect(first?.order_date).toBe("2026-01-02");
	});
});

/** Runs as the owner in a transaction that is always rolled back, so tests never affect each other. */
function rolledBack<T>(run: (client: Client) => Promise<T>): Promise<T> {
	return asOwner(async (client) => {
		await client.query("BEGIN");
		try {
			return await run(client);
		} finally {
			await client.query("ROLLBACK");
		}
	});
}

describe("the normalized tables (0003 to 0005)", () => {
	it("keep every sale: 251 lines, 125 orders, the same revenue as the sheet", SLOW, async () => {
		const [totals] = await forShared({ orgId: "demo" }, (db) =>
			db.companyQuery(
				`SELECT count(*)::int AS lines, count(DISTINCT order_id)::int AS orders,
				        sum(quantity * unit_price) =
				          -- Summed from the raw text cells, without using 1NF.
				          (SELECT sum(q::numeric * u::numeric) FROM staging.flat_sales f,
				                  ROWS FROM (string_to_table(f.quantity, $2), string_to_table(f.unit_price, $2)) AS c (q, u)
				            WHERE f.org_id = $1) AS same_revenue
				   FROM public.order_items WHERE org_id = $1`,
				["; "],
			),
		);
		expect(totals).toEqual({ lines: 251, orders: 125, same_revenue: true });
	});

	it("settle the two contradictions, and are readable by the Worker", SLOW, async () => {
		await forShared({ orgId: "demo" }, async (db) => {
			expect(await db.companyQuery("SELECT city FROM public.customers WHERE org_id = $1 AND name = $2", ["Al-Noor Traders"])).toEqual([
				{ city: "Islamabad" },
			]);
			expect((await db.companyQuery("SELECT name FROM public.categories WHERE org_id = $1 ORDER BY name")).map((r) => r.name)).toEqual([
				"Cleaning",
				"Office",
				"Packaging",
				"Storage",
			]);
		});
	});

	it("keep the price paid when the catalog price changes", SLOW, async () => {
		await rolledBack(async (client) => {
			const revenue = "SELECT sum(quantity * unit_price) AS r FROM public.order_items WHERE org_id = $1";
			const before = (await client.query(revenue, ["demo"])).rows[0]?.r;
			await client.query("UPDATE public.products SET list_price = list_price * 2 WHERE org_id = $1", ["demo"]);
			expect((await client.query(revenue, ["demo"])).rows[0]?.r).toBe(before);
		});
	});

	// Each statement breaks one rule. org-b is another company with its own copy of the data.
	const ids = "(SELECT order_id FROM public.orders WHERE org_id = @ORG ORDER BY order_id LIMIT 1)";
	const product = "(SELECT product_id FROM public.products WHERE org_id = @ORG ORDER BY product_id LIMIT 1)";
	const customer = "(SELECT customer_id FROM public.customers WHERE org_id = @ORG ORDER BY customer_id LIMIT 1)";
	const of = (sql: string, org: string) => sql.replace("@ORG", `'${org}'`);
	it.each([
		["an order for another company's customer", /foreign key/, `INSERT INTO public.orders (org_id, customer_id, order_no, order_date) VALUES ('org-b', ${of(customer, "demo")}, 'X-1', '2026-01-01')`],
		["a line for another company's product", /foreign key/, `INSERT INTO public.order_items VALUES ('org-b', ${of(ids, "org-b")}, 99, ${of(product, "demo")}, 1, 1)`],
		["a line on another company's order", /foreign key/, `INSERT INTO public.order_items VALUES ('org-b', ${of(ids, "demo")}, 99, ${of(product, "org-b")}, 1, 1)`],
		["a quantity of zero", /check constraint/, "UPDATE public.order_items SET quantity = 0 WHERE org_id = 'demo'"],
		["a negative price", /check constraint/, "UPDATE public.products SET list_price = -1 WHERE org_id = 'demo'"],
		["a second customer with the same email", /unique constraint/, "INSERT INTO public.customers (org_id, name, email, city) SELECT org_id, 'Copy', email, city FROM public.customers WHERE org_id = 'demo'"],
		["a customer with no city", /not-null constraint/, "INSERT INTO public.customers (org_id, name, email) VALUES ('demo', 'A', 'a@b.example')"],
	])("refuse %s", SLOW, async (_what, message, sql) => {
		await rolledBack(async (client) => {
			await seedCompany(client, "org-b");
			await expect(client.query(sql)).rejects.toThrow(message);
		});
	});
});

describe("policies and product descriptions (0012)", () => {
	const passage = "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES";
	/** The same number 1,024 times, made in SQL. */
	const filled = (n: number) => `array_fill(${n}::real, ARRAY[1024])::vector`;
	/** An embedding that is 0 everywhere, except at the given positions. */
	const pointing = (numbers: Record<number, number>) => Array.from({ length: DIMENSIONS }, (_, i) => numbers[i] ?? 0);
	/** Version n of a policy has n rules, each naming its version. Rule 1 points along the first number, rule 2 along the second, and so on. */
	const version = (n: number): EmbeddedPolicy => ({
		documentId: "discounts",
		title: `Version ${n}`,
		model: TEST_MODEL,
		passages: Array.from({ length: n }, (_, i) => ({ line: i + 1, content: `${i + 1}. Version ${n}.`, embedding: pointing({ [i]: 1 }) })),
	});

	it("describe every sample product in one sentence, with no embedding yet", SLOW, async () => {
		const products = await forShared({ orgId: "demo" }, (db) =>
			db.companyQuery<{ name: string; description: string; embedded: boolean }>(
				"SELECT name, description, description_embedding IS NOT NULL AS embedded FROM public.products WHERE org_id = $1",
			),
		);
		expect(products).toHaveLength(11);
		for (const { name, description, embedded } of products) {
			expect(description, name).toMatch(/^[A-Z][^.]+\.$/);
			expect(embedded, name).toBe(false);
		}
		expect(new Set(products.map((p) => p.description)).size).toBe(11);
	});

	it("let the Worker add a document, search it by meaning, and delete it with all its rules", SLOW, async () => {
		await forShared(
			{ orgId: "org-policies" },
			async (db) => {
				await replacePolicy(db, version(3), null);
				// Points mostly the same way as rule 2, a little like rule 1, and not at all like rule 3.
				const nearest = await db.companyQuery<{ line: number; similarity: number }>(
					"SELECT line, 1 - (embedding <=> $2) AS similarity FROM public.policy_passages WHERE org_id = $1 ORDER BY embedding <=> $2 LIMIT 3",
					[toVector(pointing({ 0: 0.6, 1: 0.8 }))],
				);
				expect(nearest.map((p) => p.line)).toEqual([2, 1, 3]);
				for (const [i, similarity] of [0.8, 0.6, 0].entries()) expect(nearest[i]?.similarity).toBeCloseTo(similarity, 5);

				await db.companyQuery("DELETE FROM public.policy_documents WHERE org_id = $1 AND document_id = 'discounts'");
				expect(await db.companyQuery("SELECT line FROM public.policy_passages WHERE org_id = $1")).toEqual([]);
			},
			{ write: true },
		);
	});

	it("let the Worker replace a document whole, also when five people do it at once", SLOW, async () => {
		const org = { orgId: "org-replace" };
		const saved = () =>
			forShared(org, (db) =>
				db.companyQuery<{ title: string; updated_by: string; contents: string[] }>(
					`SELECT d.title, d.updated_by, array_agg(p.content ORDER BY p.line) AS contents
					   FROM public.policy_documents d JOIN public.policy_passages p USING (org_id, document_id)
					  WHERE d.org_id = $1 GROUP BY 1, 2`,
				),
			);
		await Promise.all([5, 4, 3, 2, 1].map((n) => forShared(org, (db) => replacePolicy(db, version(n), `user-${n}`), { write: true })));
		const [last, ...others] = await saved();
		expect(others).toEqual([]);
		// Whoever came last, all of their version is there and nothing of another one.
		const n = last?.contents.length ?? 0;
		expect(last).toEqual({ title: `Version ${n}`, updated_by: `user-${n}`, contents: version(n).passages.map((p) => p.content) });

		// A version that can't be saved leaves the old one as it was.
		const bad = { ...version(2), passages: version(2).passages.map((p) => ({ ...p, line: 1 })) };
		await expect(forShared(org, (db) => replacePolicy(db, bad, "user-9"), { write: true })).rejects.toThrow(/unique constraint/);
		expect(await saved()).toEqual([last]);
	});

	it.each([
		["a rule in a document that doesn't exist", /foreign key/, `${passage} ('demo', 'nothing', 1, 'A', ${filled(1)}, 'm')`],
		["a rule in another company's document", /foreign key/, `${passage} ('demo', 'only-b', 2, 'A', ${filled(1)}, 'm')`],
		["the same line twice", /unique constraint/, `${passage} ('org-b', 'only-b', 1, 'A', ${filled(1)}, 'm')`],
		["line zero", /check constraint/, `${passage} ('org-b', 'only-b', 0, 'A', ${filled(1)}, 'm')`],
		["a rule with no words", /check constraint/, `${passage} ('org-b', 'only-b', 2, ' ', ${filled(1)}, 'm')`],
		["a rule with no embedding", /not-null constraint/, `${passage} ('org-b', 'only-b', 2, 'A', NULL, 'm')`],
		["an embedding of all zeros", /check constraint/, `${passage} ('org-b', 'only-b', 2, 'A', ${filled(0)}, 'm')`],
		["an embedding of the wrong length", /expected 1024 dimensions, not 3/, `${passage} ('org-b', 'only-b', 2, 'A', '[1,2,3]', 'm')`],
		["an embedding that doesn't say which model made it", /not-null constraint/, `${passage} ('org-b', 'only-b', 2, 'A', ${filled(1)}, NULL)`],
		["a document ID that isn't a plain name", /check constraint/, "INSERT INTO public.policy_documents (org_id, document_id, title) VALUES ('org-b', 'Discount Rules', 'A')"],
		["a product embedding without its model", /products_embedding_complete/, `UPDATE public.products SET description_embedding = ${filled(1)} WHERE org_id = 'demo'`],
		["a product embedding without a description", /products_embedding_complete/, `UPDATE public.products SET description = NULL, description_embedding = ${filled(1)}, description_embedding_model = 'm' WHERE org_id = 'demo'`],
	])("refuse %s", SLOW, async (_what, message, sql) => {
		await rolledBack(async (client) => {
			await addPolicy(client, "org-b", "only-b", ["1. One rule."]);
			await expect(client.query(sql)).rejects.toThrow(message);
		});
	});
});

describe("the vector index (0013)", () => {
	const question = "Can opened goods be returned?";
	const embedder = chooseEmbedder("test", () => Promise.reject(new Error("not used")));

	/** Postgres would read three rules one by one. This leaves it only the index, as in a table with far more of them. */
	const throughIndex = (orgId: string, seen: { plan?: string } = {}): ForCaller => (run, options) =>
		forShared(
			{ orgId },
			(db) =>
				run({
					...db,
					companyQuery: async (sql, params = []) => {
						if (!sql.includes("<=>")) return db.companyQuery(sql, params);
						await db.catalogQuery("SELECT set_config('enable_sort', 'off', true), set_config('enable_seqscan', 'off', true), set_config('enable_bitmapscan', 'off', true)");
						seen.plan = JSON.stringify(await db.companyQuery(`EXPLAIN ${sql}`, params));
						return db.companyQuery(sql, params);
					},
				}),
			options,
		);

	it("never hides a small company's rules behind a bigger one's", { timeout: 90_000 }, async () => {
		await asOwner(async (client) => {
			// No two are equally near to the question: Postgres may give equals in either order.
			await addPolicy(client, "org-few", "returns", ["1. Opened goods can't come back.", "2. Unopened goods can be returned.", "3. The customer pays for returned goods in full."]);
			await addPolicy(client, "org-crowd", "returns", [`1. ${question}`]);
			// 300 more rules, every one nearer to the question than any of the small company's.
			await client.query(
				`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
				 SELECT org_id, document_id, 1 + g, content, embedding + (SELECT array_agg(CASE WHEN i = g THEN 0.01 ELSE 0 END ORDER BY i) FROM generate_series(1, 1024) AS i)::real[]::vector, embedding_model
				   FROM public.policy_passages, generate_series(1, 300) AS g WHERE org_id = 'org-crowd'`,
			);
		});
		const lines = async (forTenant: ForCaller) => (await searchPolicies(forTenant, embedder, question)).passages.map((p) => p.line);
		const seen: { plan?: string } = {};
		const found = await lines(throughIndex("org-few", seen));
		expect(seen.plan).toContain("policy_passages_embedding_idx");
		expect(found).toEqual(await lines((run) => forShared({ orgId: "org-few" }, run)));
		expect(found).toHaveLength(3);

		// What it would be without the settings: the crowd fills the index's 40 places, and the search abstains.
		const forgetful: ForCaller = (run, options) =>
			throughIndex("org-few")((db) => run({ ...db, catalogQuery: (sql, params) => (sql.includes("hnsw.iterative_scan") ? Promise.resolve([]) : db.catalogQuery(sql, params)) }), options);
		expect(await lines(forgetful)).toEqual([]);
	});
});

describe("seeding a company", () => {
	it("copies all the demo data once, with links inside the new company", SLOW, async () => {
		await rolledBack(async (client) => {
			const demo = await countRows(client, "demo");
			expect(demo).toEqual({ "staging.flat_sales": 245, customers: 9, categories: 4, products: 11, orders: 125, order_items: 251 });
			expect(await seedCompany(client, "org-b")).toBe(true);
			expect(await countRows(client, "org-b")).toEqual(demo);
			// Running it again changes nothing, for either company.
			expect(await seedCompany(client, "org-b")).toBe(false);
			expect(await countRows(client, "org-b")).toEqual(demo);
			expect(await countRows(client, "demo")).toEqual(demo);

			// Same customer and product on every line, not just the same number of lines.
			const lines = `SELECT o.order_no, i.line_no, c.email, p.name, g.name AS category, i.quantity, i.unit_price
			                 FROM public.order_items i
			                 JOIN public.orders o USING (org_id, order_id)
			                 JOIN public.customers c USING (org_id, customer_id)
			                 JOIN public.products p USING (org_id, product_id)
			                 JOIN public.categories g USING (org_id, category_id)
			                WHERE i.org_id = $1 ORDER BY 1, 2`;
			expect((await client.query(lines, ["org-b"])).rows).toEqual((await client.query(lines, ["demo"])).rows);

			// The descriptions come along; no embedding or policy does.
			const described = "SELECT name, description, description_embedding FROM public.products WHERE org_id = $1 ORDER BY name";
			const products = (await client.query(described, ["org-b"])).rows;
			expect(products).toEqual((await client.query(described, ["demo"])).rows);
			for (const p of products) expect(p).toMatchObject({ description: expect.any(String), description_embedding: null });
			expect((await client.query("SELECT 1 FROM public.policy_documents WHERE org_id = $1", ["org-b"])).rows).toEqual([]);
		});
	});

	it("refuses the demo company and anything that isn't a company ID", SLOW, async () => {
		await rolledBack(async (client) => {
			await expect(seedCompany(client, "demo")).rejects.toThrow(/already has the sample data/);
			await expect(seedCompany(client, "org:b")).rejects.toThrow(/isn't a company ID/);
		});
	});
});

describe("the migration runner", () => {
	it("applied every file once, and a second run changes nothing", SLOW, async () => {
		const result = await asOwner((client) => runMigrations(client, MIGRATIONS));
		expect(result.applied).toEqual([]);
		expect(result.alreadyApplied).toEqual(orderMigrations(MIGRATIONS).map((m) => m.name));
	});

	it("refuses a migration that was edited after it ran", SLOW, async () => {
		const edited = MIGRATIONS.map((m, i) => (i === 0 ? { ...m, sql: `${m.sql}\n-- changed` } : m));
		await expect(asOwner((client) => runMigrations(client, edited))).rejects.toThrow(/was edited after it ran/);
	});

	it("refuses when an applied migration's file is gone", SLOW, async () => {
		await expect(asOwner((client) => runMigrations(client, []))).rejects.toThrow(/its file is gone/);
	});

	it("rolls back a failing migration completely", SLOW, async () => {
		const broken = [...MIGRATIONS, { name: "9999_broken.sql", sql: "CREATE TABLE public.half_done (id int); SELECT * FROM no_such_table;" }];
		await expect(asOwner((client) => runMigrations(client, broken))).rejects.toThrow(/9999_broken.sql" failed and was rolled back/);
		const leftovers = await asOwner(async (client) => {
			const tables = await client.query("SELECT to_regclass('public.half_done') AS t");
			const recorded = await client.query("SELECT 1 FROM public.schema_migrations WHERE name = '9999_broken.sql'");
			return { table: tables.rows[0]?.t, recorded: recorded.rows.length };
		});
		expect(leftovers).toEqual({ table: null, recorded: 0 });
	});

	it("keeps row values out of its error", SLOW, async () => {
		const broken = [...MIGRATIONS, { name: "9999_broken.sql", sql: "SELECT name::int FROM public.customers;" }];
		const error = await asOwner((client) => runMigrations(client, broken)).then(
			() => "it ran",
			(e: unknown) => String(e),
		);
		expect(error).toMatch(/9999_broken.sql" failed and was rolled back: a value in the data was refused \(Postgres code 22P02\)$/);
	});

	it("rejects badly named or duplicate-numbered files before touching the database", () => {
		expect(() => orderMigrations([{ name: "create_customers.sql", sql: "" }])).toThrow(/must be named like/);
		expect(() =>
			orderMigrations([
				{ name: "0002_a.sql", sql: "" },
				{ name: "0002_b.sql", sql: "" },
			]),
		).toThrow(/share the number 0002/);
	});
});
