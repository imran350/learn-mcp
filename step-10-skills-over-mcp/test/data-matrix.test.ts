import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEMO_ORG, setCompany } from "../db/company.ts";
import { countRows, seedCompany } from "../db/seed.ts";
import { toolRunner } from "../src/tools/errors.ts";
import { addPolicy, asOwner, B, forShared, termOf, threeCompanies } from "./companies.ts";
import { callMcp, callTool, type Connection } from "./helpers.ts";
import { partOfTest } from "./on-its-own.ts";
import { playbookOf } from "./playbooks.ts";
import { allReads, each, TOOL_NAMES } from "./tool-calls.ts";

// THE DATA MATRIX (book lesson 19.12): every table and every tool, as every
// company and as none, for reads and writes. Each must find nothing of another
// company's, and all of its own.
//
// Tables are looked up in Postgres, not listed here, so a new one can't be
// forgotten. One mistake this file can't see: a tool query with no company
// filter. The policies hide the other companies' rows, so the reply is still
// right. test/query-check.test.ts catches that one.

const SLOW = { timeout: 60_000 };

let a: Connection;
let b: Connection;
let c: Connection;
/** Every table with an org_id, as schema.table. */
let tables: string[];
/** What is really in each table, seen by the owner: company -> rows. */
let truth: Map<string, Map<string, number>>;

// The connector may only read and add orders, so most forbidden writes would
// stop at "permission denied" and never reach a policy. This role, made only on
// the test branch, may write everything. Whatever stops it is a policy.
const WRITER = "matrix_writer";

beforeAll(async () => {
	({ a, b, c } = await threeCompanies());
	await asOwner(async (client) => {
		await client.query(`CREATE ROLE ${WRITER} NOLOGIN NOBYPASSRLS`);
		await client.query(`GRANT ${WRITER} TO CURRENT_USER WITH SET TRUE`);
		await client.query(`GRANT USAGE ON SCHEMA public, staging TO ${WRITER}`);
		await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, staging TO ${WRITER}`);
		const found = await client.query(
			`SELECT format('%I.%I', n.nspname, t.relname) AS name FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
			  WHERE t.relkind IN ('r', 'p') AND n.nspname !~ '^(pg_|information_schema$)'
			    AND EXISTS (SELECT FROM pg_attribute WHERE attrelid = t.oid AND attname = 'org_id' AND NOT attisdropped) ORDER BY 1`,
		);
		tables = found.rows.map((r) => String(r.name));
		// The matrix needs a row of the demo company's in every table, and the
		// migrations give this one none: no row means the shared tier.
		await client.query("INSERT INTO public.tenants (org_id, tier) VALUES ($1, 'shared'), ($2, 'shared') ON CONFLICT DO NOTHING", [DEMO_ORG, a.orgId]);
		await client.query("INSERT INTO public.company_settings (org_id, currency) VALUES ($1, 'PKR'), ($2, 'EUR')", [DEMO_ORG, a.orgId]);
		await client.query("INSERT INTO public.company_playbook (org_id, product_terms) VALUES ($1, '{Demo terms}'), ($2, '{Terms of A}')", [DEMO_ORG, a.orgId]);
		for (const orgId of [DEMO_ORG, a.orgId]) await addPolicy(client, orgId, "discounts", ["1. New customers get 15% off."]);
		truth = new Map();
		for (const table of tables) {
			const { rows } = await client.query(`SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY 1`);
			truth.set(table, new Map(rows.map((r) => [r.org_id, r.n])));
		}
	});
}, 90_000);

afterEach(() => vi.restoreAllMocks());

/** A transaction as the writer role, always rolled back. */
function asWriter<T>(run: (client: Client) => Promise<T>): Promise<T> {
	return asOwner(async (client) => {
		await client.query("BEGIN");
		try {
			await client.query(`SET LOCAL ROLE ${WRITER}`);
			return await run(client);
		} finally {
			await client.query("ROLLBACK");
		}
	});
}

/** Tries one statement and undoes it. Says how many rows it touched, or what stopped it. */
async function attempt(client: Client, sql: string, params: unknown[]): Promise<string> {
	await client.query("SAVEPOINT attempt");
	try {
		return `${(await client.query(sql, params)).rowCount} rows`;
	} catch (error) {
		return /row-level security policy/.test(String(error)) ? "refused by the policy" : `not refused by the policy: ${String(error)}`;
	} finally {
		await client.query("ROLLBACK TO SAVEPOINT attempt");
	}
}

describe("data matrix: every table", () => {
	it("knows them all: only the migration list has no company", SLOW, async () => {
		expect(tables).toHaveLength(15);
		const { rows } = await asOwner((client) =>
			client.query(
				`SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
				  WHERE schemaname !~ '^(pg_|information_schema$)' AND format('%I.%I', schemaname, tablename) <> ALL ($1)`,
				[tables],
			),
		);
		expect(rows).toEqual([{ name: "public.schema_migrations" }]);
	});

	it("shows and changes only the company that is set, and nothing when none is", SLOW, async () => {
		const wrong = await each(tables, (table) =>
			asWriter(async (client) => {
				const problems: string[] = [];
				const check = (what: string, got: unknown, want: unknown) => {
					if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${table}, ${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
				};
				// Not set at all comes first: once set, a setting can only go back to "".
				for (const [name, orgId] of [["never set", undefined], ["empty", ""], ["demo", DEMO_ORG], ["A", a.orgId], ["B", b.orgId], ["C", c.orgId]] as const) {
					if (orgId !== undefined) await setCompany(client, orgId);
					const own = truth.get(table)?.get(orgId ?? "") ?? 0;
					const { rows } = await client.query(`SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY 1`);
					check(`read as ${name}`, rows, own > 0 ? [{ org_id: orgId, n: own }] : []);
					check(`update as ${name}`, await attempt(client, `UPDATE ${table} SET org_id = org_id`, []), `${own} rows`);
					const others = "WHERE org_id IS DISTINCT FROM $1";
					check(`delete others as ${name}`, await attempt(client, `DELETE FROM ${table} ${others}`, [orgId ?? ""]), "0 rows");
				}
				return problems;
			}),
		);
		expect(wrong.flat()).toEqual([]);
	});

	it("refuses a row for another company, whoever is asking", SLOW, async () => {
		const wrong = await each(tables, async (table) => {
			const row = await asOwner(async (client) => (await client.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE org_id = $1 LIMIT 1`, [DEMO_ORG])).rows[0]?.row);
			return asWriter(async (client) => {
				const problems: string[] = [];
				const add = `INSERT INTO ${table} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_record(NULL::${table}, $1)`;
				const forB = JSON.stringify({ ...row, org_id: b.orgId });
				const refused = async (what: string, sql: string, params: unknown[]) => {
					const result = await attempt(client, sql, params);
					if (result !== "refused by the policy") problems.push(`${table}, ${what}: ${result}`);
				};
				await refused("add B's row with no company set", add, [forB]);
				for (const [name, orgId] of [["demo", DEMO_ORG], ["C", c.orgId]] as const) {
					await setCompany(client, orgId);
					await refused(`add B's row as ${name}`, add, [forB]);
				}
				await setCompany(client, DEMO_ORG);
				await refused("move demo's rows to B", `UPDATE ${table} SET org_id = $1`, [b.orgId]);
				return problems;
			});
		});
		expect(wrong.flat()).toEqual([]);
	});

	it("holds for the Worker's own role too", SLOW, async () => {
		const readable = ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "public.tenants", "public.company_settings", "public.company_playbook", "public.policy_documents", "public.policy_passages", "staging.flat_sales"];
		await each([a, b, c], ({ orgId }) =>
			forShared({ orgId }, async (db) => {
				for (const table of readable) {
					// No filter on purpose: only the policy is at work.
					const rows = await db.catalogQuery(`SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY 1`);
					const own = truth.get(table)?.get(orgId) ?? 0;
					expect(rows, table).toEqual(own > 0 ? [{ org_id: orgId, n: own }] : []);
				}
			}),
		);
		const addForB = `INSERT INTO public.orders (org_id, customer_id, order_no, order_date)
			SELECT $1, customer_id, 'X-1', '2026-01-01' FROM public.customers LIMIT 1`;
		await expect(forShared(a, (db) => db.catalogQuery(addForB, [b.orgId]), { write: true })).rejects.toThrow(/row-level security policy/);
	});

	it("keeps 200 alternating transactions on one connection apart", SLOW, async () => {
		await partOfTest(async () => {
			const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
			client.on("error", () => {});
			await client.connect();
			try {
				const turn = (orgId: string) => `BEGIN; SELECT set_config('app.tenant_id', '${orgId}', true);
					SELECT string_agg(DISTINCT org_id, ',') AS seen FROM public.orders; COMMIT;
					SELECT count(*)::int AS between FROM public.orders;`;
				// Ten pairs per message, so this takes 10 round trips, not 1,000.
				for (let i = 0; i < 10; i++) {
					const results = (await client.query((turn(a.orgId) + turn(b.orgId)).repeat(10))) as unknown as { rows: Record<string, unknown>[] }[];
					const rows = results.flatMap((r) => r.rows).filter((r) => "seen" in r || "between" in r);
					expect(rows).toEqual(Array.from({ length: 10 }, () => [{ seen: a.orgId }, { between: 0 }, { seen: b.orgId }, { between: 0 }]).flat());
				}
			} finally {
				await client.end();
			}
		});
	});

	it("lets the seed run under the policies, touching only the new company", SLOW, async () => {
		await asWriter(async (client) => {
			expect(await seedCompany(client, "org-new")).toBe(true);
			const copied = await countRows(client, "org-new");
			expect(copied).toEqual({ "staging.flat_sales": 245, customers: 9, categories: 4, products: 11, orders: 125, order_items: 251 });
			expect(await countRows(client, DEMO_ORG)).toEqual(copied);
			expect((await countRows(client, b.orgId)).orders).toBe(2);
		});
	});
});

describe("data matrix: every tool", () => {
	/** Names, places and order numbers that only the other companies have. */
	let foreign: Record<"a" | "b" | "c", string[]>;

	beforeAll(async () => {
		const { rows } = await asOwner((client) =>
			client.query(
				`SELECT DISTINCT org_id, word FROM (
				   SELECT org_id, unnest(ARRAY[name, email, city]) AS word FROM public.customers
				   UNION ALL SELECT org_id, name FROM public.categories
				   UNION ALL SELECT org_id, unnest(ARRAY[name, description]) FROM public.products
				   UNION ALL SELECT org_id, content FROM public.policy_passages
				   UNION ALL SELECT org_id, unnest(product_terms || sign_off_steps) FROM public.company_playbook
				   UNION ALL SELECT org_id, order_no FROM public.orders) AS words WHERE word IS NOT NULL`,
			),
		);
		const people = { a, b, c };
		const notOwn = (key: keyof typeof people) => {
			const own = new Set(rows.filter((r) => r.org_id === people[key].orgId).map((r) => r.word));
			const others = Object.values(people).filter((p) => p !== people[key]);
			return [...rows.map((r) => String(r.word)).filter((w) => !own.has(w)), ...others.flatMap((p) => [p.orgId, p.userId, p.email])];
		};
		foreign = { a: notOwn("a"), b: notOwn("b"), c: notOwn("c") };
	});

	it("is in this test, and none takes a company or user as input", SLOW, async () => {
		const response = await callMcp(a.token, 1, "tools/list", {});
		const { result } = (await response.json()) as { result: { tools: { name: string; inputSchema: { properties?: object } }[] } };
		expect(result.tools.map((t) => t.name).sort()).toEqual(TOOL_NAMES);
		const inputs = result.tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}).map((name) => `${t.name}.${name}`));
		// The one exception is the role to give someone else. It says nothing about the caller.
		expect(inputs.filter((name) => /org|company|tenant|user|role/i.test(name.split(".")[1] ?? ""))).toEqual(["invite_member.role"]);
	});

	it("returns nothing of another company's, and everything of its own", SLOW, async () => {
		// What each company should get back, worked out by the owner.
		const { rows } = await asOwner((client) =>
			client.query(
				`SELECT o.org_id, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity * i.unit_price)::float8 AS revenue,
				        min(o.order_date)::text AS first, max(o.order_date)::text AS last
				   FROM public.orders o JOIN public.order_items i USING (org_id, order_id) GROUP BY 1`,
			),
		);
		const nothing = { orders: 0, revenue: 0, first: null, last: null };
		const people = { a, b, c };
		const problems: string[] = [];
		for (const { who, call, tool, args, reply } of await allReads(people)) {
			const { orgId } = people[who];
			const text = JSON.stringify(reply);
			if (reply.isError) problems.push(`${call} failed: ${text}`);
			for (const word of foreign[who]) if (text.includes(JSON.stringify(word).slice(1, -1))) problems.push(`${call} shows "${word}"`);

			const own = rows.find((r) => r.org_id === orgId) ?? nothing;
			const got = reply.structuredContent ?? {};
			const check = (field: string, value: unknown, want: unknown) => {
				if (value !== want) problems.push(`${call} says ${field} is ${JSON.stringify(value)}, expected ${JSON.stringify(want)}`);
			};
			if ("firstOrderDate" in got) check("firstOrderDate", got.firstOrderDate, own.first);
			if ("lastOrderDate" in got) check("lastOrderDate", got.lastOrderDate, own.last);
			if ("totalOrders" in got) check("totalOrders", got.totalOrders, own.orders);
			if ("totalRevenue" in got) check("totalRevenue", got.totalRevenue, own.revenue);
			if ("normalizedTotal" in got) check("normalizedTotal", got.normalizedTotal, own.revenue);
			if ("sheetRows" in got) check("sheetRows", got.sheetRows, truth.get("staging.flat_sales")?.get(orgId) ?? 0);
			if (tool === "list_orders" && !args.customer) {
				check("matchingOrders", got.matchingOrders, own.orders);
				check("matchingTotal", got.matchingTotal, own.revenue);
			}
			if (tool === "open_order_form") {
				check("customers listed", (got.customers as unknown[]).length, truth.get("public.customers")?.get(orgId) ?? 0);
				check("products listed", (got.products as unknown[]).length, truth.get("public.products")?.get(orgId) ?? 0);
			}
			if (tool === "get_company_settings") check("currency", got.currency, who === "a" ? "EUR" : null);
			if (tool === "search_sales_policy") check("rules found", (got.passages as unknown[]).length > 0, who !== "c");
			if (tool === "find_products") check("products found", (got.products as unknown[]).length > 0, who === (args.need === "a drill for a job" ? "b" : "a"));
			if (tool === "list_my_companies") check("companies found", (got.companies as unknown[]).length, 1);
			if (tool === "describe_schema") {
				for (const t of got.tables as { name: string; rowCount: number }[]) check(`${t.name}.rowCount`, t.rowCount, truth.get(`public.${t.name}`)?.get(orgId) ?? 0);
			}
			if (Array.isArray(got.rows) && tool !== "compare_designs" && args.question !== "price_changes") check("rows found", got.rows.length > 0, own.orders > 0);
		}
		expect(problems).toEqual([]);
	});

	it("gives each company its own playbook as a skill, and nobody else's", SLOW, async () => {
		const people = { a, b, c };
		const own = { a: ["Terms of A"], b: [termOf(B)], c: [] };
		for (const who of ["a", "b", "c"] as const) {
			const { text, saved } = await playbookOf(people[who].token);
			expect(saved.productTerms, who).toEqual(own[who]);
			expect(foreign[who].filter((word) => text.includes(JSON.stringify(word).slice(1, -1))), who).toEqual([]);
		}
	});

	it("answers the same for another company's name as for one that doesn't exist", SLOW, async () => {
		const ask: Record<string, (name: string) => [tool: string, args: Record<string, unknown>]> = {
			"list_orders by customer": (name: string) => ["list_orders", { customer: name }],
			"list_orders by product": (name: string) => ["list_orders", { product: name }],
			"create_order for a customer": (name: string) => ["create_order", { customer: name, items: [{ product: "x", quantity: 1 }], requestId: "matrix-not-found" }],
			"create_order for a product": (name: string) => ["create_order", { customer: "shop@b.example", items: [{ product: name, quantity: 1 }], requestId: "matrix-not-found" }],
		};
		const cases = Object.entries(ask).flatMap(([what, toCall]) =>
			// The same length, and no word in common with anything real.
			(what.includes("product") ? ["Steel Shelf Unit (5-tier)", "Bubble Wrap Roll 50m"] : ["Al-Noor Traders", "orders@alnoor-traders.example"]).map((real) => ({ what, toCall, real })),
		);
		await each(cases, async ({ what, toCall, real }) => {
			const madeUp = "Q".repeat(real.length);
			const [theirs, nobodys] = await Promise.all(
				[real, madeUp].map(async (name) => JSON.stringify(await callTool(b.token, ...toCall(name))).replaceAll(name, "NAME")),
			);
			expect(theirs, what).toBe(nobodys);
			expect(theirs, what).toMatch(/No orders match|No customer has|No product is called/);
		});
	});

	it("keeps 20 simultaneous calls apart", SLOW, async () => {
		const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => callTool((i % 2 ? b : a).token, "list_orders", { limit: 1 })));
		expect(replies.map((r) => r.structuredContent?.matchingOrders)).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 ? 2 : 125)));
	});

	it("puts no row in the log or the reply when a query fails", SLOW, async () => {
		const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
		let raw = "";
		const run = toolRunner({ orgId: b.orgId, userId: b.userId, clientId: "vitest", requestId: "matrix" });
		const reply = await run("create_order", "Try again.", async () => {
			try {
				await forShared(b, (db) => db.companyQuery("SELECT order_no::int FROM public.orders WHERE org_id = $1"));
			} catch (error) {
				raw = String(error);
				throw error;
			}
			throw new Error("An order number isn't a whole number, so that should have failed.");
		});
		// Postgres's own error does carry the row, so this proves something.
		expect(raw).toContain("B-only-1");
		const seen = JSON.stringify([reply, logged.flatMap((spy) => spy.mock.calls)]);
		expect(seen).toContain("22P02");
		expect(seen).not.toMatch(/B-only|SELECT|public\.orders/);
	});
});

// What the policies can't cover (book lesson 19.10), read from Postgres itself.
describe("role check: nothing goes around the policies", () => {
	const facts = async (sql: string, params: unknown[] = []) => (await asOwner((client) => client.query(sql, params))).rows;

	it("forces the same policy on every business table", SLOW, async () => {
		const rows = await facts(
			`SELECT format('%I.%I', n.nspname, t.relname) AS name, t.relrowsecurity AND t.relforcerowsecurity AS forced,
			        (SELECT json_agg(json_build_array(p.permissive, p.roles, p.cmd, p.qual, p.with_check)) FROM pg_policies p
			          WHERE p.schemaname = n.nspname AND p.tablename = t.relname) AS policies
			   FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
			  WHERE format('%I.%I', n.nspname, t.relname) = ANY ($1) ORDER BY 1`,
			[tables],
		);
		const mine = "(org_id = current_setting('app.tenant_id'::text, true))";
		expect(rows).toEqual(tables.map((name) => ({ name, forced: true, policies: [["PERMISSIVE", ["public"], "ALL", mine, mine]] })));
	});

	it("gives the connector no SECURITY DEFINER function, unsafe view or materialized view", SLOW, async () => {
		expect(
			await facts(
				`SELECT p.oid::regprocedure::text AS name FROM pg_proc p
				  WHERE p.prosecdef AND has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')
				    AND has_schema_privilege('stockroom_connector', p.pronamespace, 'USAGE')`,
			),
		).toEqual([]);
		expect(
			await facts(
				`SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
				  WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
				    AND has_any_column_privilege('stockroom_connector', c.oid, 'SELECT')
				    AND (c.relkind = 'm' OR NOT coalesce(c.reloptions && ARRAY['security_invoker=true', 'security_invoker=on', 'security_invoker=1'], false))`,
			),
		).toEqual([]);
	});

	it("lets neither role TRUNCATE a table, now or one made later", SLOW, async () => {
		const canTruncate = `SELECT r.rolname, t.oid::regclass::text AS name FROM pg_class t, pg_roles r
			WHERE t.relkind IN ('r', 'p') AND t.relnamespace::regnamespace::text IN ('public', 'staging')
			  AND r.rolname IN (current_user, 'stockroom_connector') AND has_table_privilege(r.oid, t.oid, 'TRUNCATE')`;
		await asOwner(async (client) => {
			await client.query("BEGIN");
			await client.query("CREATE TABLE public.made_later (org_id text)");
			expect((await client.query(canTruncate)).rows).toEqual([]);
			await client.query("ROLLBACK");
		});
	});
});
