/// <reference types="vite/client" />
import { env, withEnv } from "cloudflare:workers";
import type { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Migration, orderMigrations, runMigrations } from "../db/migrate.ts";
import { migrateAll } from "../db/migrate-all.ts";
import { type FindCompany, findCompanyWith } from "../db/real-company.ts";
import { type CompanyToEmbed, embedCompanies, type EmbeddedCompany } from "../db/embed-company.ts";
import { COMPANY_TABLES, findLeftovers, removeLeftovers, totalRows } from "../db/remove-unknown.ts";
import { SAMPLE_PLAYBOOKS } from "../db/sample-playbooks.ts";
import { seedCompany } from "../db/seed.ts";
import { chooseEmbedder } from "../src/search/embeddings.ts";
import { changeRoute, companyRoute, type InDatabase, loadSampleData } from "../db/tenant-route.ts";
import { TOOL_NAMES, type ToolName } from "../src/call-log.ts";
import { forTenant } from "../src/db/client.ts";
import { bindingFor, parseRoute, type TenantRoute } from "../src/tenant/route.ts";
import { toolContext } from "../src/tools/context.ts";
import { addMarkedCompany, addPolicy, asOwner, forShared, termOf } from "./companies.ts";
import { callingDirectly, callMcp, callTool, type Connection, connectNewUser, EMPTY_CACHE, type ToolResult } from "./helpers.ts";
import { logOf } from "./logs.ts";
import { undoBeforeNextTest } from "./on-its-own.ts";
import { askMcp, playbookOf } from "./playbooks.ts";
import { PLAYBOOK, REVIEW } from "./skill-files.ts";
import { allReads, VALID } from "./tool-calls.ts";

// THE ROUTER: does each company's call reach that company's database, and no other?
//
// Row-level security can't answer that. It hides other companies' rows, but a
// company's OWN order saved in the wrong database breaks no policy. So each
// company here also has DECOY rows, under its own ID, in the database it must
// not use. A call that goes to the wrong place shows them.

const SLOW = { timeout: 90_000 };

const ENTERPRISE: TenantRoute = { tier: "enterprise", binding: "HYPERDRIVE_ENTERPRISE" };
const SHARED: TenantRoute = { tier: "shared", binding: null };

/** On the shared tier, with no tenants row, like every company that just signed up. */
let small: Connection;
/** On the enterprise tier. */
let retailer: Connection;

const setRow = (orgId: string, tier: string, binding: string | null) =>
	asOwner((client) =>
		client.query(
			"INSERT INTO public.tenants (org_id, tier, binding) VALUES ($1, $2, $3) ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, binding = excluded.binding",
			[orgId, tier, binding],
		),
	);

beforeAll(async () => {
	small = await connectNewUser();
	retailer = await connectNewUser();
	await setRow(retailer.orgId, ENTERPRISE.tier, ENTERPRISE.binding);
	await asOwner(async (client) => {
		await addMarkedCompany(client, small.orgId, "small-own");
		await addMarkedCompany(client, retailer.orgId, "retailer-DECOY");
	}, "shared");
	await asOwner(async (client) => {
		await addMarkedCompany(client, retailer.orgId, "retailer-own");
		await addMarkedCompany(client, small.orgId, "small-DECOY");
	}, "enterprise");
}, 90_000);

afterEach(() => vi.restoreAllMocks());

interface Opened {
	shared: number;
	enterprise: number;
}

/**
 * Runs `run` with both bindings swapped for ones that count each connection the
 * Worker opens. A URL can be replaced, or be an error, to act as a database
 * that is down. The settings cache is swapped too, so it can't hide a
 * connection that a tool would have opened.
 */
async function counting<T>(run: () => Promise<T>, urls: { shared?: string | Error; enterprise?: string | Error } = {}): Promise<{ result: T; opened: Opened }> {
	const opened: Opened = { shared: 0, enterprise: 0 };
	const binding = (name: keyof Opened, url: string | Error) => ({
		get connectionString(): string {
			opened[name]++;
			if (url instanceof Error) throw url;
			return url;
		},
	});
	const swapped = {
		...env,
		SETTINGS_CACHE: EMPTY_CACHE,
		HYPERDRIVE: binding("shared", urls.shared ?? env.HYPERDRIVE.connectionString),
		HYPERDRIVE_ENTERPRISE: binding("enterprise", urls.enterprise ?? env.HYPERDRIVE_ENTERPRISE.connectionString),
	};
	const result = await (withEnv(swapped, () => callingDirectly(run)) as Promise<T>);
	return { result, opened };
}

const DOWN = new Error("password=hunter2 at ep-secret.neon.tech");
/** These use only the sign-in data in D1. The others use the company's database. */
const D1_TOOLS: readonly ToolName[] = ["who_am_i", "list_company_members", "list_my_companies", "invite_member", "remove_member"];

const orders = (database: "shared" | "enterprise", orgId: string) =>
	asOwner(async (client) => (await client.query("SELECT order_no FROM public.orders WHERE org_id = $1 ORDER BY order_no", [orgId])).rows.map((r) => String(r.order_no)), database);
const newOrder = (who: Connection, marker: string): Promise<ToolResult> =>
	callTool(who.token, "create_order", { customer: "shop@b.example", items: [{ product: `${marker} Drill`, quantity: 1 }], requestId: crypto.randomUUID() });

describe("a shared company never reaches the dedicated database", () => {
	it("through any read tool: it sees its shared rows, and no decoy", SLOW, async () => {
		const replies = (await allReads({ small })).map((r) => ({ ...r, text: JSON.stringify(r.reply) }));
		expect(replies.filter((r) => r.reply.isError || /DECOY|retailer/.test(r.text)).map((r) => r.call)).toEqual([]);
		expect(replies.find((r) => r.tool === "list_orders")?.text).toContain("small-own-1");
	});

	it("when it saves an order", SLOW, async () => {
		const before = { shared: await orders("shared", small.orgId), enterprise: await orders("enterprise", small.orgId) };
		const orderNo = ((await newOrder(small, "small-own")).structuredContent?.order as { orderNo: string }).orderNo;
		expect(await orders("shared", small.orgId)).toEqual([...before.shared, orderNo].sort());
		expect(await orders("enterprise", small.orgId)).toEqual(before.enterprise);
	});

	it("with any tool: the enterprise connection is never opened", SLOW, async () => {
		for (const tool of TOOL_NAMES) {
			const { opened } = await counting(() => callTool(small.token, tool, VALID[tool]));
			// The tier lookup, then the tool's own work.
			expect(opened, tool).toEqual({ shared: D1_TOOLS.includes(tool) ? 1 : 2, enterprise: 0 });
		}
	});

	it("so it still works when the dedicated database is down", SLOW, async () => {
		const { result } = await counting(() => callTool(small.token, "list_orders", {}), { enterprise: DOWN });
		expect(JSON.stringify(result)).toContain("small-own-1");
	});
});

describe("the enterprise company never reaches the shared database", () => {
	it("through any read tool: it sees its own database's rows, and no decoy", SLOW, async () => {
		const replies = (await allReads({ retailer })).map((r) => ({ ...r, text: JSON.stringify(r.reply) }));
		expect(replies.filter((r) => r.reply.isError || /DECOY|small-/.test(r.text)).map((r) => r.call)).toEqual([]);
		expect(replies.find((r) => r.tool === "list_orders")?.text).toContain("retailer-own-1");
		// And no reply tells the user which tier or binding they are on.
		expect(replies.filter((r) => /enterprise|hyperdrive/i.test(r.text)).map((r) => r.call)).toEqual([]);
	});

	it("when it saves an order", SLOW, async () => {
		const before = { shared: await orders("shared", retailer.orgId), enterprise: await orders("enterprise", retailer.orgId) };
		const orderNo = ((await newOrder(retailer, "retailer-own")).structuredContent?.order as { orderNo: string }).orderNo;
		expect(await orders("enterprise", retailer.orgId)).toEqual([...before.enterprise, orderNo].sort());
		expect(await orders("shared", retailer.orgId)).toEqual(before.shared);
	});

	it("except to look up its own tier, which is all it needs there", SLOW, async () => {
		// A role that can read the tenants table and nothing else. If any tool
		// wanted more from the shared database, it would fail.
		const password = crypto.randomUUID();
		await asOwner(async (client) => {
			await client.query(`CREATE ROLE route_only LOGIN NOBYPASSRLS PASSWORD '${password}'`);
			await client.query("GRANT USAGE ON SCHEMA public TO route_only");
			await client.query("GRANT SELECT ON public.tenants TO route_only");
		});
		const url = new URL(env.TEST_OWNER_DATABASE_URL);
		url.username = "route_only";
		url.password = password;
		for (const tool of TOOL_NAMES) {
			const { result, opened } = await counting(() => callTool(retailer.token, tool, VALID[tool]), { shared: url.toString() });
			expect(opened, tool).toEqual({ shared: 1, enterprise: D1_TOOLS.includes(tool) ? 0 : 1 });
			expect(result.content[0]?.text, tool).not.toContain("could not reach the database");
		}
	});

	it("even when its own database is down: the call fails, and nothing falls back", SLOW, async () => {
		const before = await orders("shared", retailer.orgId);
		for (const tool of TOOL_NAMES.filter((name) => !D1_TOOLS.includes(name))) {
			const { result, opened } = await counting(() => callTool(retailer.token, tool, VALID[tool]), { enterprise: DOWN });
			expect(result.isError, tool).toBe(true);
			expect(result.content[0]?.text, tool).toContain("could not reach the database");
			expect(JSON.stringify(result), tool).not.toMatch(/DECOY|hunter2|ep-secret/);
			expect(opened, tool).toEqual({ shared: 1, enterprise: 1 });
		}
		expect(await orders("shared", retailer.orgId)).toEqual(before);
	});
});

describe("each company's settings", () => {
	const saved = (database: "shared" | "enterprise", orgId: string) =>
		asOwner(async (client) => (await client.query("SELECT currency FROM public.company_settings WHERE org_id = $1", [orgId])).rows.map((r) => r.currency), database);

	it("are saved in its own database only, and cached under its own key", SLOW, async () => {
		await asOwner((client) => client.query("INSERT INTO public.company_settings (org_id, currency) VALUES ($1, 'XAF')", [small.orgId]), "enterprise");
		await asOwner((client) => client.query("INSERT INTO public.company_settings (org_id, currency) VALUES ($1, 'XAF') ON CONFLICT (org_id) DO UPDATE SET currency = 'XAF'", [retailer.orgId]), "shared");

		for (const [who, currency] of [[small, "GBP"], [retailer, "SAR"]] as const) {
			expect((await callTool(who.token, "update_company_settings", { currency })).structuredContent).toMatchObject({ currency });
			// Twice: from the database, then from the copy.
			for (const _ of [1, 2]) expect((await callTool(who.token, "get_company_settings", {})).structuredContent).toMatchObject({ currency });
			expect(await env.SETTINGS_CACHE.get(`org:${who.orgId}:settings`, "json")).toMatchObject({ currency });
		}
		expect([await saved("shared", small.orgId), await saved("enterprise", small.orgId)]).toEqual([["GBP"], ["XAF"]]);
		expect([await saved("shared", retailer.orgId), await saved("enterprise", retailer.orgId)]).toEqual([["XAF"], ["SAR"]]);
	});
});

describe("each company's playbook", () => {
	it("comes from its own database only, and a change is saved there", SLOW, async () => {
		for (const { who, own, opened } of [
			// Three requests, each with its tier lookup in the shared database.
			{ who: small, own: "small-own", opened: { shared: 6, enterprise: 0 } },
			{ who: retailer, own: "retailer-own", opened: { shared: 3, enterprise: 3 } },
		]) {
			const before = await counting(() => playbookOf(who.token));
			expect(before.opened, own).toEqual(opened);
			expect(before.result.saved.productTerms, own).toEqual([termOf(own)]);
			expect(before.result.text, own).not.toContain("DECOY");

			const changed = await callTool(who.token, "update_company_playbook", { yearlyTarget: 60_000 });
			expect(changed.structuredContent, own).toMatchObject({ yearlyTarget: 60_000, productTerms: [termOf(own)] });
			expect((await playbookOf(who.token)).saved.yearlyTarget, own).toBe(60_000);
		}
		const targets = (database: "shared" | "enterprise") =>
			asOwner(async (client) => Object.fromEntries((await client.query("SELECT org_id, yearly_target::float8 AS target FROM public.company_playbook WHERE org_id = ANY ($1)", [[small.orgId, retailer.orgId]])).rows.map((r) => [r.org_id, r.target])), database);
		expect(await targets("shared")).toEqual({ [small.orgId]: 60_000, [retailer.orgId]: null });
		expect(await targets("enterprise")).toEqual({ [small.orgId]: null, [retailer.orgId]: 60_000 });
	});

	it("can't be read while that database is down, and nothing says why inside. The shared skill still opens", SLOW, async () => {
		const ask = (method: string, uri?: string) => counting(() => askMcp(retailer.token, method, uri ? { uri } : {}), { enterprise: DOWN });
		const replies: unknown[] = [];
		const { raw } = await logOf(async () => {
			for (const [method, uri] of [["skills/list"], ["skills/get", PLAYBOOK], ["resources/read", PLAYBOOK]] as [string, string?][]) {
				const { result, opened } = await ask(method, uri);
				expect(result.error, method).toEqual({ code: -32_603, message: expect.stringContaining("could not load its skills") });
				expect(opened, method).toEqual({ shared: 1, enterprise: 1 });
				replies.push(result);
			}
			expect((await ask("resources/read", REVIEW)).result.error).toBeUndefined();
		});
		expect(JSON.stringify(replies) + raw).not.toMatch(/DECOY|hunter2|ep-secret/);
	});
});

describe("when the server can't tell which database to use, it refuses", () => {
	/** Every tool, and listing them, must get a 503 that says nothing about why inside. */
	async function refusesEverything(who: Connection, code: string, cause: string | undefined, urls: Parameters<typeof counting>[1]): Promise<void> {
		for (const tool of [...TOOL_NAMES, undefined]) {
			let opened: Opened | undefined;
			let status = 0;
			let text = "";
			const { lines, raw } = await logOf(async () => {
				const counted = await counting(async () => {
					const response = await (tool ? callMcp(who.token, 1, "tools/call", { name: tool, arguments: VALID[tool] }) : callMcp(who.token, 1, "tools/list", {}));
					status = response.status;
					text = await response.text();
				}, urls);
				opened = counted.opened;
			});
			expect(status, tool).toBe(503);
			expect(JSON.parse(text), tool).toMatchObject({ error: { message: expect.stringContaining("nothing was read or changed") } });
			// One try at the lookup, then nothing: no second connection anywhere.
			expect(opened, tool).toEqual({ shared: 1, enterprise: 0 });
			expect(lines.map(({ company, tool, outcome, code, cause }) => ({ company, tool, outcome, code, cause })), tool).toEqual([
				{ company: `org:${who.orgId}`, tool, outcome: "failed", code, cause },
			]);
			expect(text + raw, tool).not.toMatch(/hunter2|ep-secret|RETIRED|DECOY/);
		}
	}

	it("the shared database is down, for a company on either tier", SLOW, async () => {
		await refusesEverything(retailer, "tier_lookup_failed", "Error", { shared: DOWN });
		await refusesEverything(small, "tier_lookup_failed", "Error", { shared: DOWN });
	});

	it("the row names a binding this Worker doesn't have", SLOW, async () => {
		const moved = await connectNewUser();
		await setRow(moved.orgId, "enterprise", "HYPERDRIVE_RETIRED");
		await refusesEverything(moved, "unknown_route", undefined, {});
	});

	it("the row makes no sense: no guess is ever made", () => {
		expect(parseRoute([])).toEqual(SHARED);
		expect(parseRoute([SHARED])).toEqual(SHARED);
		expect(parseRoute([ENTERPRISE])).toEqual(ENTERPRISE);
		for (const bad of [
			{ tier: "gold", binding: null },
			{ tier: "Shared", binding: null },
			{ tier: "", binding: null },
			{ tier: null, binding: null },
			{},
			{ tier: "enterprise", binding: null },
			{ tier: "enterprise", binding: "HYPERDRIVE" },
			{ tier: "enterprise", binding: "AUTH_DB" },
			{ tier: "shared", binding: "HYPERDRIVE_ENTERPRISE" },
		]) {
			expect(parseRoute([bad]), JSON.stringify(bad)).toBeUndefined();
			expect(() => bindingFor(bad as unknown as TenantRoute), JSON.stringify(bad)).toThrow(/no known database route/);
		}
		expect(parseRoute([SHARED, ENTERPRISE])).toBeUndefined();
	});

	it("a caller forgot the route altogether: the router throws before it connects", SLOW, async () => {
		const { opened } = await counting(async () => {
			const noRoute = { orgId: small.orgId } as unknown as Parameters<typeof forTenant>[0];
			await expect(forTenant(noRoute, (db) => db.catalogQuery("SELECT 1"))).rejects.toThrow(/no known database route/);
		});
		expect(opened).toEqual({ shared: 0, enterprise: 0 });
	});
});

describe("the tenants table", () => {
	it("is read on every request, so a change takes effect on the next call", SLOW, async () => {
		const seen = async () => JSON.stringify(await callTool(retailer.token, "list_orders", {}));
		expect(await seen()).toContain("retailer-own-1");
		const moveBack = () => setRow(retailer.orgId, ENTERPRISE.tier, ENTERPRISE.binding);
		// If this stops half-way, later tests would find the decoys, as if the routing were wrong.
		undoBeforeNextTest(moveBack);
		await setRow(retailer.orgId, "shared", null);
		expect(await seen()).toContain("retailer-DECOY-1");
		await moveBack();
		expect(await seen()).toContain("retailer-own-1");
	});

	it("shows the Worker's role the caller's own row only", SLOW, async () => {
		const all = (who: Connection) => forShared(who, (db) => db.catalogQuery("SELECT org_id, tier, binding FROM public.tenants"));
		expect(await all(retailer)).toEqual([{ org_id: retailer.orgId, ...ENTERPRISE }]);
		expect(await all(small)).toEqual([]);
	});

	it("refuses a row the router couldn't use, and one database for two companies", SLOW, async () => {
		for (const [org, tier, binding, why] of [
			["org-x", "gold", null, /check constraint/],
			["org-x", "enterprise", null, /tenants_binding_only_for_enterprise/],
			["org-x", "shared", "HYPERDRIVE_X", /tenants_binding_only_for_enterprise/],
			["org-x", "enterprise", "HYPERDRIVE", /check constraint/],
			["org:x", "shared", null, /check constraint/],
			["org-x", "enterprise", "HYPERDRIVE_ENTERPRISE", /unique constraint/],
		] as const) {
			await expect(setRow(org, tier, binding), `${org} ${tier} ${binding}`).rejects.toThrow(why);
		}
	});
});

describe("no tool can tell which tier it is on", () => {
	it("because its context doesn't say", () => {
		const ctx = toolContext({ orgId: "org-a", userId: "u", role: "admin", ...ENTERPRISE, clientId: "app", requestId: "r" });
		expect(Object.keys(ctx).sort()).toEqual(["clientId", "forTenant", "orgId", "requestId", "role", "userId"]);
		expect(JSON.stringify(ctx)).not.toMatch(/enterprise|hyperdrive/i);
		expect(() => Object.assign(ctx, { orgId: "org-b" })).toThrow(TypeError);
	});

	it("and its code never mentions a tier, a binding, the tenants table or a database driver", () => {
		const files = import.meta.glob<string>("../src/tools/*.ts", { query: "?raw", import: "default", eager: true });
		// registerAppTool is for the tools that open a widget.
		const tools = Object.entries(files).filter(([, code]) => /\bregister(App)?Tool\(/.test(code));
		expect(tools).toHaveLength(TOOL_NAMES.length);
		for (const [path, code] of tools) expect(code, path).not.toMatch(/\btiers?\b|\bbinding|HYPERDRIVE|\btenants\b|enterprise|from "pg"|db\/client|cloudflare:workers/i);
	});
});

const FILES = import.meta.glob<string>("../db/migrations/*.sql", { query: "?raw", import: "default", eager: true });
const MIGRATIONS: Migration[] = Object.entries(FILES).map(([path, sql]) => ({ name: path.split("/").at(-1) ?? path, sql }));

describe("every tenant database", () => {
	it("has the same migrations, extensions, columns, policies and rights", SLOW, async () => {
		const facts = (database: "shared" | "enterprise") =>
			asOwner(async (client) => {
				const rows = async (sql: string) => (await client.query(sql)).rows;
				return {
					migrations: await rows("SELECT name, checksum FROM public.schema_migrations ORDER BY 1"),
					// An extension belongs to one database, so having it in one says nothing about the other.
					extensions: await rows("SELECT extname, extversion FROM pg_extension ORDER BY 1"),
					columns: await rows(
						"SELECT table_schema, table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema IN ('public', 'staging') ORDER BY 1, 2, 3",
					),
					policies: await rows("SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check FROM pg_policies ORDER BY 1, 2, 3"),
					forced: await rows(
						"SELECT oid::regclass::text AS name, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relkind = 'r' AND relnamespace::regnamespace::text IN ('public', 'staging') ORDER BY 1",
					),
					rights: await rows(
						"SELECT table_schema, table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'stockroom_connector' ORDER BY 1, 2, 3",
					),
				};
			}, database);
		const [shared, enterprise] = await Promise.all([facts("shared"), facts("enterprise")]);
		expect(shared.migrations).toHaveLength(MIGRATIONS.length);
		expect(shared.extensions.map((e) => e.extname)).toContain("vector");
		expect(shared.policies).toHaveLength(15);
		expect(enterprise).toEqual(shared);
	});

	it("is migrated in turn, and the runner stops at the first failure", async () => {
		const started: string[] = [];
		const target = (name: string, fails = false) => ({
			name,
			migrate: async () => {
				started.push(name);
				if (fails) throw new Error("it broke");
				return ["0010_tenants.sql"];
			},
		});
		expect(await migrateAll([target("one"), target("two", true), target("three"), target("four")])).toEqual({
			done: [{ name: "one", applied: ["0010_tenants.sql"] }],
			failed: { name: "two", reason: "it broke" },
			notStarted: ["three", "four"],
		});
		expect(started).toEqual(["one", "two"]);

		started.length = 0;
		expect(await migrateAll([target("one"), target("two")])).toMatchObject({ done: [{ name: "one" }, { name: "two" }], notStarted: [] });
		expect(started).toEqual(["one", "two"]);
	});

	it("is left as it was when a real migration fails on the one before it", SLOW, async () => {
		const broken = [...MIGRATIONS, { name: "9999_broken.sql", sql: "CREATE TABLE public.half_done (id int); SELECT * FROM no_such_table;" }];
		const target = (database: "shared" | "enterprise") => ({
			name: database,
			migrate: () => asOwner(async (client) => (await runMigrations(client, broken)).applied, database),
		});
		const result = await migrateAll([target("shared"), target("enterprise")]);
		expect(result).toMatchObject({ done: [], failed: { name: "shared", reason: expect.stringContaining("9999_broken.sql") }, notStarted: ["enterprise"] });
		for (const database of ["shared", "enterprise"] as const) {
			const { rows } = await asOwner((client) => client.query("SELECT to_regclass('public.half_done') AS t, max(name) AS last FROM public.schema_migrations"), database);
			expect(rows, database).toEqual([{ t: null, last: orderMigrations(MIGRATIONS).at(-1)?.name }]);
		}
	});
});

/** A transaction open on both databases, undone afterwards, with the enterprise binding free to take. */
async function undone(run: (inDatabase: InDatabase, clients: { shared: Client; enterprise: Client }) => Promise<void>): Promise<void> {
	await asOwner(
		(shared) =>
			asOwner(async (enterprise) => {
				await shared.query("BEGIN");
				await enterprise.query("BEGIN");
				try {
					await shared.query("DELETE FROM public.tenants WHERE org_id = $1", [retailer.orgId]);
					await run((binding, work) => work(binding === "HYPERDRIVE" ? shared : enterprise), { shared, enterprise });
				} finally {
					await shared.query("ROLLBACK");
					await enterprise.query("ROLLBACK");
				}
			}, "enterprise"),
		"shared",
	);
}

/** Says yes to every ID, for the tests that aren't about that. */
const anyCompany: FindCompany = async (orgId) => ({ name: orgId });

describe("changing a tier, as the operator script does", () => {
	it("moves a company that has no data yet, and back", SLOW, async () => {
		await undone(async (inDatabase, { shared }) => {
			expect(await companyRoute(shared, "org-new")).toEqual(SHARED);
			expect(await changeRoute(inDatabase, anyCompany, "org-new", ENTERPRISE)).toEqual({ name: "org-new", from: SHARED, changed: true });
			expect(await companyRoute(shared, "org-new")).toEqual(ENTERPRISE);
			expect(await changeRoute(inDatabase, anyCompany, "org-new", ENTERPRISE)).toEqual({ name: "org-new", from: ENTERPRISE, changed: false });
			expect(await changeRoute(inDatabase, anyCompany, "org-new", SHARED)).toEqual({ name: "org-new", from: ENTERPRISE, changed: true });
			expect(await companyRoute(shared, "org-new")).toEqual(SHARED);
		});
	});

	it("refuses a company with rows in either database, and changes nothing", SLOW, async () => {
		await undone(async (inDatabase, { shared, enterprise }) => {
			await seedCompany(shared, "org-here");
			await seedCompany(enterprise, "org-there");
			await expect(changeRoute(inDatabase, anyCompany, "org-here", ENTERPRISE)).rejects.toThrow(/in the HYPERDRIVE database/);
			await expect(changeRoute(inDatabase, anyCompany, "org-there", ENTERPRISE)).rejects.toThrow(/in the HYPERDRIVE_ENTERPRISE database/);
			// Saved settings count too: they would stay behind.
			await enterprise.query("INSERT INTO public.company_settings (org_id, currency) VALUES ('org-set', 'PKR')");
			await expect(changeRoute(inDatabase, anyCompany, "org-set", ENTERPRISE)).rejects.toThrow(/settings\) in the HYPERDRIVE_ENTERPRISE database/);
			await enterprise.query("INSERT INTO public.company_playbook (org_id, monthly_target) VALUES ('org-plan', 5)");
			await expect(changeRoute(inDatabase, anyCompany, "org-plan", ENTERPRISE)).rejects.toThrow(/a playbook or settings\) in the HYPERDRIVE_ENTERPRISE database/);
			// And so do its policies: they are the company's own words.
			await addPolicy(shared, "org-rules", "discounts", ["1. No discounts."]);
			await expect(changeRoute(inDatabase, anyCompany, "org-rules", ENTERPRISE)).rejects.toThrow(/policies, a playbook or settings\) in the HYPERDRIVE database/);
			expect(await companyRoute(shared, "org-here")).toEqual(SHARED);
			expect(await companyRoute(shared, "org-there")).toEqual(SHARED);
		});
	});

	it("refuses the demo company, and anything that isn't a company ID", SLOW, async () => {
		await undone(async (inDatabase) => {
			await expect(changeRoute(inDatabase, anyCompany, "demo", ENTERPRISE)).rejects.toThrow(/sample data/);
			await expect(changeRoute(inDatabase, anyCompany, "org:b", ENTERPRISE)).rejects.toThrow(/isn't a company ID/);
		});
	});
});

describe("npm run embed", () => {
	const find = findCompanyWith((sql, params) => env.AUTH_DB.prepare(sql).bind(...params).raw());
	const embedder = chooseEmbedder("test", () => Promise.reject(new Error("no network in tests")));
	const discounts = (percent: number) => ({
		documentId: "discounts",
		title: "Discounts",
		rules: [{ line: 3, content: `1. A new customer gets ${percent}% off.` }, { line: 4, content: "2. Two discounts are never added together." }],
	});
	const returns = { documentId: "returns", title: "Returns", rules: [{ line: 3, content: "1. Opened goods can't be returned." }] };

	const policiesIn = async (client: Client, orgIds: string[]) =>
		(await client.query("SELECT org_id, document_id, line, content, embedding_model, embedding::text FROM public.policy_passages WHERE org_id = ANY ($1) ORDER BY 1, 2, 3", [orgIds])).rows;
	const productsIn = async (client: Client, orgId: string) =>
		(await client.query("SELECT description_embedding_model AS model, count(*)::int AS n FROM public.products WHERE org_id = $1 GROUP BY 1", [orgId])).rows;

	/** Two new companies with the sample data, one on each tier, and their policies. */
	async function twoToEmbed(inDatabase: InDatabase): Promise<[CompanyToEmbed, CompanyToEmbed]> {
		const a = await connectNewUser();
		const b = await connectNewUser();
		await changeRoute(inDatabase, find, b.orgId, ENTERPRISE);
		await loadSampleData(inDatabase, find, a.orgId, "company-a");
		await loadSampleData(inDatabase, find, b.orgId, "company-b");
		return [{ orgId: a.orgId, policies: [discounts(15), returns] }, { orgId: b.orgId, policies: [discounts(10)] }];
	}

	it("saves each company's policies and product embeddings in its own database only", SLOW, async () => {
		await undone(async (inDatabase, { shared, enterprise }) => {
			const [a, b] = await twoToEmbed(inDatabase);
			const saved: EmbeddedCompany[] = [];
			await embedCompanies(inDatabase, find, embedder, [a, b], (company) => saved.push(company));
			expect(saved).toEqual([
				{ orgId: a.orgId, name: expect.any(String), binding: "HYPERDRIVE", documents: 2, passages: 3, products: 11 },
				{ orgId: b.orgId, name: expect.any(String), binding: "HYPERDRIVE_ENTERPRISE", documents: 1, passages: 2, products: 11 },
			]);

			// Each embedding belongs to the text beside it.
			const expected = async ({ orgId, policies }: CompanyToEmbed) => {
				const rows = policies.flatMap((p) => p.rules.map((rule) => ({ org_id: orgId, document_id: p.documentId, ...rule, embedding_model: embedder.model })));
				const embeddings = await embedder.embed(rows.map((r) => r.content));
				return rows.map((row, i) => ({ ...row, embedding: (embeddings[i] ?? []).map(Math.fround) }));
			};
			const read = async (client: Client) => (await policiesIn(client, [a.orgId, b.orgId])).map((r) => ({ ...r, embedding: (JSON.parse(r.embedding) as number[]).map(Math.fround) }));
			expect(await read(shared)).toEqual(await expected(a));
			expect(await read(enterprise)).toEqual(await expected(b));

			expect(await productsIn(shared, a.orgId)).toEqual([{ model: embedder.model, n: 11 }]);
			expect(await productsIn(enterprise, b.orgId)).toEqual([{ model: embedder.model, n: 11 }]);
			expect([await productsIn(shared, b.orgId), await productsIn(enterprise, a.orgId)]).toEqual([[], []]);
		});
	});

	it("replaces a document when it runs again, and leaves the company's others alone", SLOW, async () => {
		await undone(async (inDatabase, { shared }) => {
			const [a] = await twoToEmbed(inDatabase);
			const run = (policies: CompanyToEmbed["policies"]) => embedCompanies(inDatabase, find, embedder, [{ orgId: a.orgId, policies }], () => {});
			await run(a.policies);
			await run(a.policies);
			expect(await policiesIn(shared, [a.orgId])).toHaveLength(3);
			await run([{ ...discounts(20), rules: discounts(20).rules.slice(0, 1) }]);
			expect((await policiesIn(shared, [a.orgId])).map((p) => p.content)).toEqual(["1. A new customer gets 20% off.", "1. Opened goods can't be returned."]);
		});
	});

	it("changes nothing for anyone when an embedding is wrong, or an admin's own version would be lost", SLOW, async () => {
		await undone(async (inDatabase, { shared, enterprise }) => {
			const companies = await twoToEmbed(inDatabase);
			const [a, b] = companies;
			const onSaved = vi.fn();
			// Right for the first company's texts, one number short for the last product of the second.
			let asked = 0;
			const failing = chooseEmbedder("workers-ai", async (texts) => {
				asked++;
				return { data: texts.map((_, i) => new Array<number>(asked === 5 && i === texts.length - 1 ? 1023 : 1024).fill(1)) };
			});
			await expect(embedCompanies(inDatabase, find, failing, companies, onSaved)).rejects.toThrow("Embedding 11 of 11 from @cf/baai/bge-m3 has 1023 numbers, not 1024.");
			expect(asked).toBe(5);

			await enterprise.query("INSERT INTO public.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'discounts', 'Ours', 'an-admin')", [b.orgId]);
			await expect(embedCompanies(inDatabase, find, embedder, companies, onSaved)).rejects.toThrow("has saved their own version of: discounts");

			expect(onSaved).not.toHaveBeenCalled();
			expect([await policiesIn(shared, [a.orgId, b.orgId]), await policiesIn(enterprise, [a.orgId, b.orgId])]).toEqual([[], []]);
			expect(await productsIn(shared, a.orgId)).toEqual([{ model: null, n: 11 }]);
		});
	});

	it("refuses the demo company, one company twice and an ID nobody has, before Neon is opened", SLOW, async () => {
		const inDatabase = vi.fn();
		const run = (...orgIds: string[]) => embedCompanies(inDatabase, find, embedder, orgIds.map((orgId) => ({ orgId, policies: [returns] })), () => {});
		await expect(run("demo")).rejects.toThrow("needs no policies");
		await expect(run(small.orgId, small.orgId)).rejects.toThrow("can't go to the same company");
		await expect(run(small.orgId, "PASTE-B-ID")).rejects.toThrow('No company has the ID "PASTE-B-ID"');
		expect(inDatabase).not.toHaveBeenCalled();
	});
});

// It really happened: a placeholder was passed instead of company B's ID. Neon
// took it, so an ID that nobody has got the enterprise binding and 645 rows.
describe("an ID that no company has, in the operator scripts", () => {
	const PLACEHOLDER = "PASTE-B-ID-FROM-CHATGPT";
	/** The scripts' own lookup, on the tests' sign-in database. */
	const find = findCompanyWith((sql, params) => env.AUTH_DB.prepare(sql).bind(...params).raw());

	it("isn't found, however close it is to a real one", SLOW, async () => {
		expect(await find(small.orgId)).toEqual({ name: expect.stringMatching(/company$/) });
		for (const wrong of [PLACEHOLDER, small.orgId.toLowerCase(), `${small.orgId} `, small.orgId.slice(0, -1), small.userId, "demo", "%", ""]) {
			expect(await find(wrong), wrong).toBeUndefined();
		}
	});

	it("is refused by tenant:set-tier and db:seed before Neon is opened", SLOW, async () => {
		const inDatabase = vi.fn();
		await expect(changeRoute(inDatabase, find, PLACEHOLDER, ENTERPRISE)).rejects.toThrow(`No company has the ID "${PLACEHOLDER}"`);
		await expect(loadSampleData(inDatabase, find, PLACEHOLDER, "company-b")).rejects.toThrow(`No company has the ID "${PLACEHOLDER}"`);
		// Not being able to look is not the same as finding nothing, and stops everything too.
		const broken: FindCompany = async () => {
			throw new Error("not signed in");
		};
		await expect(changeRoute(inDatabase, broken, small.orgId, ENTERPRISE)).rejects.toThrow("not signed in");
		await expect(loadSampleData(inDatabase, broken, small.orgId, "company-a")).rejects.toThrow("not signed in");
		await expect(removeLeftovers(inDatabase, broken, small.orgId, 1)).rejects.toThrow("not signed in");
		expect(inDatabase).not.toHaveBeenCalled();
	});

	it("doesn't get in the way of a real company, which is loaded into its own database", SLOW, async () => {
		const { orgId } = await connectNewUser();
		await undone(async (inDatabase, { shared }) => {
			expect(await changeRoute(inDatabase, find, orgId, ENTERPRISE)).toMatchObject({ name: (await find(orgId))?.name, changed: true });
			expect(await loadSampleData(inDatabase, find, orgId, "company-b")).toMatchObject({ binding: "HYPERDRIVE_ENTERPRISE", seeded: true, counts: { orders: 125 }, playbookAdded: true });
			expect((await shared.query("SELECT 1 FROM public.orders WHERE org_id = $1", [orgId])).rows).toEqual([]);
		});
	});

	it("isn't needed for a playbook: each company gets another sample, once, and an admin's own is left alone", SLOW, async () => {
		const [a, b] = [await connectNewUser(), await connectNewUser()];
		await undone(async (inDatabase, { shared, enterprise }) => {
			await changeRoute(inDatabase, find, b.orgId, ENTERPRISE);
			const load = async ({ orgId }: Connection, name: "company-a" | "company-b") => (await loadSampleData(inDatabase, find, orgId, name)).playbookAdded;
			const rows = async (client: Client) =>
				(await client.query("SELECT org_id, monthly_target::float8 AS target, product_terms, sign_off_steps, updated_by FROM public.company_playbook WHERE org_id = ANY ($1)", [[a.orgId, b.orgId]])).rows;
			const row = ({ orgId }: Connection, name: "company-a" | "company-b") => {
				const { monthlyTarget, productTerms, signOffSteps } = SAMPLE_PLAYBOOKS[name];
				return { org_id: orgId, target: monthlyTarget, product_terms: productTerms, sign_off_steps: signOffSteps, updated_by: null };
			};
			expect([await load(a, "company-a"), await load(b, "company-b")]).toEqual([true, true]);
			expect([await rows(shared), await rows(enterprise)]).toEqual([[row(a, "company-a")], [row(b, "company-b")]]);

			await shared.query("UPDATE public.company_playbook SET monthly_target = 1, updated_by = 'an-admin' WHERE org_id = $1", [a.orgId]);
			expect(await load(a, "company-b")).toBe(false);
			expect(await rows(shared)).toEqual([{ ...row(a, "company-a"), target: 1, updated_by: "an-admin" }]);
		});
	});

	// The longest test here: it loads all the sample data and then sends many queries, one after
	// another. On a slow line, beside other test files, that took more than 90 seconds.
	it("can be cleaned up without touching anyone else", { timeout: 240_000 }, async () => {
		const next = await connectNewUser();
		await undone(async (inDatabase, clients) => {
			/** Every row of three companies that must stay as they are. */
			const others = async () => {
				const hashes: unknown[] = [];
				for (const client of [clients.shared, clients.enterprise]) {
					for (const table of COMPANY_TABLES) {
						const sql = `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM ${table} t WHERE org_id = ANY ($1)`;
						hashes.push((await client.query(sql, [["demo", small.orgId, retailer.orgId]])).rows[0]);
					}
				}
				return hashes;
			};
			// The mistake, as it was made.
			await changeRoute(inDatabase, anyCompany, PLACEHOLDER, ENTERPRISE);
			await loadSampleData(inDatabase, anyCompany, PLACEHOLDER, "company-b");
			// Added in step 08: the cleanup has to know about policies too.
			await addPolicy(clients.enterprise, PLACEHOLDER, "discounts", ["1. No discounts.", "2. No exceptions."]);
			const before = await others();
			// It holds the binding, so the real company can't have it.
			await clients.shared.query("SAVEPOINT taken");
			await expect(changeRoute(inDatabase, find, next.orgId, ENTERPRISE)).rejects.toThrow(/tenants_binding|duplicate key/);
			await clients.shared.query("ROLLBACK TO SAVEPOINT taken");

			const leftovers = await findLeftovers(inDatabase, find, PLACEHOLDER);
			const there = (table: string, rows: number) => ({ binding: "HYPERDRIVE_ENTERPRISE", table, rows });
			expect(leftovers).toEqual([
				there("public.policy_passages", 2),
				there("public.policy_documents", 1),
				there("public.order_items", 251),
				there("public.orders", 125),
				there("public.products", 11),
				there("public.categories", 4),
				there("public.customers", 9),
				there("public.company_playbook", 1),
				there("staging.flat_sales", 245),
				{ binding: "HYPERDRIVE", table: "public.tenants", rows: 1 },
			]);
			// A different number means that something changed since the preview.
			await expect(removeLeftovers(inDatabase, find, PLACEHOLDER, 645)).rejects.toThrow("has 650 rows, not 645");
			expect(await findLeftovers(inDatabase, find, PLACEHOLDER)).toEqual(leftovers);

			expect(await removeLeftovers(inDatabase, find, PLACEHOLDER, totalRows(leftovers))).toEqual(leftovers);
			expect(await findLeftovers(inDatabase, find, PLACEHOLDER)).toEqual([]);
			expect(await others()).toEqual(before);
			expect(await changeRoute(inDatabase, find, next.orgId, ENTERPRISE)).toMatchObject({ changed: true });
		});
	});

	it("is the only thing the cleanup accepts: never a real company, or the demo one", SLOW, async () => {
		const inDatabase = vi.fn();
		for (const { orgId } of [small, retailer]) {
			await expect(findLeftovers(inDatabase, find, orgId)).rejects.toThrow("is a real company");
			await expect(removeLeftovers(inDatabase, find, orgId, 1)).rejects.toThrow("is a real company");
		}
		await expect(removeLeftovers(inDatabase, find, "demo", 1)).rejects.toThrow("sample data");
		expect(inDatabase).not.toHaveBeenCalled();
	});

	it("is cleaned out of every table that has companies in it", SLOW, async () => {
		for (const database of ["shared", "enterprise"] as const) {
			const { rows } = await asOwner(
				(client) =>
					client.query(
						`SELECT table_schema || '.' || table_name AS name FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
						  WHERE column_name = 'org_id' AND table_type = 'BASE TABLE' ORDER BY 1`,
					),
				database,
			);
			expect(rows.map((r) => r.name), database).toEqual([...COMPANY_TABLES].sort());
		}
	});
});
