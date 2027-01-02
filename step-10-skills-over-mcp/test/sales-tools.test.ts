import { beforeAll, describe, expect, it } from "vitest";
import { COMPARISON_NAMES } from "../src/db/designs.ts";
import { QUESTION_NAMES } from "../src/db/questions.ts";
import { B, forShared, threeCompanies } from "./companies.ts";
import { callMcp, callTool, type Connection, type ToolResult } from "./helpers.ts";

// The three sales tools, called over MCP with real tokens, against this test
// run's own Neon branch, as the three companies in companies.ts.

const SLOW = { timeout: 60_000 };

let a: Connection;
let b: Connection;
let c: Connection;

beforeAll(async () => {
	({ a, b, c } = await threeCompanies());
}, 90_000);

type Row = Record<string, string | number | null>;
const ok = (result: ToolResult): Record<string, unknown> => {
	expect(result.isError, result.content[0]?.text).toBeUndefined();
	return result.structuredContent ?? {};
};
const ask = (who: Connection, question: string, more: Record<string, unknown> = {}) =>
	callTool(who.token, "answer_business_question", { question, ...more });
const rowsOf = async (who: Connection, question: string, more: Record<string, unknown> = {}) =>
	ok(await ask(who, question, more)).rows as Row[];

describe("one company never sees another's rows", () => {
	it("in any of the ten questions", SLOW, async () => {
		await Promise.all(
			QUESTION_NAMES.map(async (question) => {
				const [forA, forB, forC] = await Promise.all([a, b, c].map((who) => ask(who, question, { limit: 50 })));
				if (!forA || !forB || !forC) throw new Error("missing answer");
				// A sees plenty, and nothing of B's. (B's marker is on every name.)
				expect((ok(forA).rows as Row[]).length, question).toBeGreaterThan(0);
				expect(JSON.stringify(forA), question).not.toContain(B);
				// Every named thing B sees is its own.
				for (const row of ok(forB).rows as Row[]) {
					for (const key of ["customer", "city", "product", "category", "order_no"]) {
						if (key in row) expect(row[key], `${question}.${key}`).toContain(B);
					}
				}
				// C has no data, so it must see none.
				expect(ok(forC), question).toMatchObject({ rows: [], firstOrderDate: null });
			}),
		);
	});

	it("in totals: A's revenue is its own copy only, not A plus the demo company plus B", SLOW, async () => {
		const [forA, forB] = await Promise.all([rowsOf(a, "average_order_value"), rowsOf(b, "average_order_value")]);
		expect(forA).toEqual([{ orders: 125, revenue: 2902350, average_order_value: 23218.8 }]);
		expect(forB).toEqual([{ orders: 2, revenue: 3300, average_order_value: 1650 }]);
	});

	it("in compare_designs", SLOW, async () => {
		await Promise.all(
			COMPARISON_NAMES.map(async (question) => {
				const [forA, forB, forC] = await Promise.all([a, b, c].map((who) => callTool(who.token, "compare_designs", { question })));
				if (!forA || !forB || !forC) throw new Error("missing answer");
				expect(ok(forA), question).toMatchObject({ sheetRows: 245, normalizedTotal: 2902350 });
				expect(JSON.stringify(forA), question).not.toContain(B);
				expect(ok(forB), question).toMatchObject({ sheetRows: 2, normalizedTotal: 3300 });
				for (const anomaly of ok(forB).anomalies as { subject: string }[]) expect(anomaly.subject).toContain(B);
				expect(ok(forC), question).toMatchObject({ sheetRows: 0, normalizedTotal: 0, differences: [], anomalies: [] });
			}),
		);
	});

	it("in describe_schema's row counts", SLOW, async () => {
		const counts = async (who: Connection) =>
			Object.fromEntries((ok(await callTool(who.token, "describe_schema", {})).tables as { name: string; rowCount: number }[]).map((t) => [t.name, t.rowCount]));
		const [forA, forB, forC] = await Promise.all([counts(a), counts(b), counts(c)]);
		expect(forA).toEqual({ customers: 9, categories: 4, products: 11, orders: 125, order_items: 251 });
		expect(forB).toEqual({ customers: 2, categories: 1, products: 3, orders: 2, order_items: 3 });
		expect(forC).toEqual({ customers: 0, categories: 0, products: 0, orders: 0, order_items: 0 });
	});

	it("even when the call names another company", SLOW, async () => {
		for (const [tool, args] of [
			["answer_business_question", { question: "best_customers" }],
			["compare_designs", { question: "revenue_by_city" }],
			["describe_schema", {}],
		] as const) {
			for (const field of ["org_id", "orgId", "companyId"]) {
				const result = await callTool(b.token, tool, { ...args, [field]: a.orgId });
				expect(result.isError, `${tool} with ${field}`).toBe(true);
				expect(result.structuredContent).toBeUndefined();
			}
		}
	});

	it("because a company query without the filter is refused before it runs", SLOW, async () => {
		await forShared(b,async (db) => {
			await expect(db.companyQuery("SELECT name FROM public.customers")).rejects.toThrow(/must filter on org_id = \$1/);
			await expect(db.companyQuery("SELECT name FROM public.customers WHERE org_id = $12")).rejects.toThrow(/must filter/);
		});
	});
});

describe("answer_business_question", () => {
	// Company B's answers, worked out by hand from its three order lines.
	it.each<[string, Row[]]>([
		["monthly_revenue", [{ month: "2026-03", orders: 1, revenue: 2300 }, { month: "2026-04", orders: 1, revenue: 1000 }]],
		["top_products", [
			{ product: `${B} Drill`, category: `${B} Tools`, units_sold: 3, revenue: 2800 },
			{ product: `${B} Saw`, category: `${B} Tools`, units_sold: 1, revenue: 500 },
		]],
		["slow_products", [
			{ product: `${B} Unsold`, units_sold: 0, revenue: 0 },
			{ product: `${B} Saw`, units_sold: 1, revenue: 500 },
			{ product: `${B} Drill`, units_sold: 3, revenue: 2800 },
		]],
		["best_customers", [
			{ customer: `${B} Shop`, city: `${B} Quetta`, orders: 1, revenue: 2300 },
			{ customer: `${B} Mart`, city: `${B} Sialkot`, orders: 1, revenue: 1000 },
		]],
		["quiet_customers", [
			{ customer: `${B} Shop`, city: `${B} Quetta`, last_order_date: "2026-03-10", orders: 1 },
			{ customer: `${B} Mart`, city: `${B} Sialkot`, last_order_date: "2026-04-15", orders: 1 },
		]],
		["revenue_by_category", [{ category: `${B} Tools`, units_sold: 4, revenue: 3300 }]],
		["revenue_by_city", [
			{ city: `${B} Quetta`, customers: 1, orders: 1, revenue: 2300 },
			{ city: `${B} Sialkot`, customers: 1, orders: 1, revenue: 1000 },
		]],
		["average_order_value", [{ orders: 2, revenue: 3300, average_order_value: 1650 }]],
		["largest_orders", [
			{ order_no: `${B}-1`, order_date: "2026-03-10", customer: `${B} Shop`, lines: 2, order_total: 2300 },
			{ order_no: `${B}-2`, order_date: "2026-04-15", customer: `${B} Mart`, lines: 1, order_total: 1000 },
		]],
		["price_changes", [{ product: `${B} Drill`, lowest_price_paid: 900, highest_price_paid: 1000, catalog_price_today: 1000 }]],
	])("answers %s correctly", SLOW, async (question, expected) => {
		expect(await rowsOf(b, question)).toEqual(expected);
	});

	it("covers exactly ten questions", () => {
		expect(QUESTION_NAMES).toHaveLength(10);
	});

	it("keeps to the period, including its first and last day", SLOW, async () => {
		const [exact, before, quiet] = await Promise.all([
			rowsOf(b, "best_customers", { from: "2026-04-15", to: "2026-04-15" }),
			rowsOf(b, "best_customers", { to: "2026-04-14" }),
			rowsOf(b, "quiet_customers", { from: "2026-04-01" }),
		]);
		expect(exact.map((r) => r.customer)).toEqual([`${B} Mart`]);
		expect(before.map((r) => r.customer)).toEqual([`${B} Shop`]);
		expect(quiet[0]).toEqual({ customer: `${B} Shop`, city: `${B} Quetta`, last_order_date: null, orders: 0 });
	});

	it("says when a period is empty, a company is empty, or there are more rows", SLOW, async () => {
		const [emptyPeriod, emptyCompany, more] = await Promise.all([
			ask(b, "top_products", { from: "2020-01-01", to: "2020-12-31" }),
			ask(c, "top_products"),
			ask(a, "top_products", { limit: 2 }),
		]);
		expect(emptyPeriod.content[0]?.text).toContain("orders run from 2026-03-10 to 2026-04-15");
		expect(emptyCompany.content[0]?.text).toContain("no orders yet");
		expect(ok(more)).toMatchObject({ truncated: true });
		expect(ok(more).rows).toHaveLength(2);
	});

	it("refuses SQL, unknown questions and bad dates", SLOW, async () => {
		for (const args of [
			{ question: "SELECT * FROM customers" },
			{ question: "best_customers; DROP TABLE customers" },
			{ question: "best_customers", sql: "SELECT 1" },
			{ question: "best_customers", from: "2026-01-01' OR '1'='1" },
			{ question: "best_customers", from: "2026-02-30" },
			{ question: "best_customers", from: "2026-05-01", to: "2026-04-01" },
			{ question: "best_customers", limit: 51 },
		]) {
			expect((await callTool(b.token, "answer_business_question", args)).isError, JSON.stringify(args)).toBe(true);
		}
	});
});

describe("compare_designs", () => {
	it("shows Al-Noor's two cities and the revenue the sheet can't add up", SLOW, async () => {
		const result = ok(await callTool(a.token, "compare_designs", { question: "revenue_by_city" }));
		expect(result.unreadableRows).toBe(4);
		expect(result.flatTotal).toBeLessThan(result.normalizedTotal as number);
		// Rawalpindi exists only in the sheet.
		expect(result.differences).toContainEqual(expect.objectContaining({ label: "Rawalpindi", normalized: null }));
		expect(result.anomalies).toContainEqual(
			expect.objectContaining({ kind: "conflicting_city", subject: "Al-Noor Traders", detail: "Islamabad on 24 rows, Rawalpindi on 6 rows" }),
		);
		expect(new Set((result.anomalies as { kind: string }[]).map((x) => x.kind))).toEqual(
			new Set(["conflicting_city", "conflicting_category", "several_values_in_one_cell", "customer_on_one_order", "product_on_one_row"]),
		);
		// The parts add up to the whole.
		const gap = (result.differences as { difference: number }[]).reduce((sum, d) => sum + d.difference, 0);
		expect(gap).toBeCloseTo((result.flatTotal as number) - (result.normalizedTotal as number), 2);
	});

	it("matches company B's figures worked out by hand", SLOW, async () => {
		const result = ok(await callTool(b.token, "compare_designs", { question: "monthly_revenue" }));
		expect(result).toMatchObject({ flatTotal: 1000, normalizedTotal: 3300, unreadableRows: 1, matchingCount: 1 });
		expect(result.differences).toEqual([{ label: "2026-03", flat: null, normalized: 2300, difference: -2300 }]);
	});
});

describe("describe_schema and the tool list", () => {
	it("reports the real keys, including org_id in each", SLOW, async () => {
		const tables = ok(await callTool(a.token, "describe_schema", {})).tables as {
			name: string; primaryKey: string; foreignKeys: string[]; uniqueKeys: string[]; checks: string[]; columns: { name: string; type: string; nullable: boolean }[];
		}[];
		expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
		for (const t of tables) for (const key of [t.primaryKey, ...t.foreignKeys, ...t.uniqueKeys]) expect(key).toContain("(org_id, ");
		const orders = tables.find((t) => t.name === "orders");
		expect(orders?.primaryKey).toBe("PRIMARY KEY (org_id, order_id)");
		expect(orders?.foreignKeys).toEqual(["FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)"]);
		expect(orders?.columns).toContainEqual({ name: "order_date", type: "date", nullable: false });
		expect(tables.find((t) => t.name === "order_items")?.checks.join()).toContain("quantity > 0");
	});

	it("marks exactly the tools that change something as writing, and takes no company from the model", SLOW, async () => {
		const listed = (await (await callMcp(a.token, 1, "tools/list", {})).json()) as {
			result: { tools: { name: string; annotations?: Record<string, boolean>; inputSchema: { properties?: object } }[] };
		};
		const tools = new Map(listed.result.tools.map((t) => [t.name, t]));
		// Destructive means it overwrites or removes something, not only adds.
		const writes: Record<string, { destructiveHint: boolean }> = {
			add_policy_document: { destructiveHint: true },
			create_order: { destructiveHint: false },
			invite_member: { destructiveHint: false },
			remove_member: { destructiveHint: true },
			update_company_playbook: { destructiveHint: true },
			update_company_settings: { destructiveHint: true },
		};
		const reads = ["answer_business_question", "compare_designs", "describe_schema", "find_products", "get_company_settings", "get_sales_summary", "list_company_members", "list_my_companies", "list_orders", "open_order_form", "search_sales_policy", "who_am_i"];
		expect([...tools.keys()].sort()).toEqual([...reads, ...Object.keys(writes)].sort());
		for (const name of reads) expect(tools.get(name)?.annotations, name).toMatchObject({ readOnlyHint: true, openWorldHint: false });
		for (const [name, hints] of Object.entries(writes)) {
			expect(tools.get(name)?.annotations, name).toMatchObject({ readOnlyHint: false, idempotentHint: true, openWorldHint: false, ...hints });
		}
		const inputs = (name: string) => Object.keys(tools.get(name)?.inputSchema.properties ?? {}).sort();
		expect(inputs("answer_business_question")).toEqual(["from", "limit", "question", "to"]);
		expect(inputs("compare_designs")).toEqual(["question"]);
		expect(inputs("create_order")).toEqual(["customer", "items", "orderDate", "requestId"]);
		expect(inputs("describe_schema")).toEqual([]);
		expect(inputs("open_order_form")).toEqual(["customer", "items", "orderDate"]);
		expect(inputs("list_my_companies")).toEqual([]);
		expect(inputs("search_sales_policy")).toEqual(["question"]);
		expect(inputs("find_products")).toEqual(["need"]);
		expect(inputs("add_policy_document")).toEqual(["document", "text"]);
		expect(inputs("update_company_settings")).toEqual(["currency", "fiscalYearStartMonth", "monthlySalesThreshold"]);
		expect(inputs("update_company_playbook")).toEqual(["monthlyTarget", "productTerms", "quarterlyTarget", "signOffSteps", "yearlyTarget"]);
		expect(inputs("invite_member")).toEqual(["email", "role"]);
		expect(inputs("remove_member")).toEqual(["email"]);
	});
});
