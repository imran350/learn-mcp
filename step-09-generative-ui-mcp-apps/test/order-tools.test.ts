import { beforeAll, describe, expect, it } from "vitest";
import { auth } from "../src/auth/index.ts";
import { type Cursor, decodeCursor, encodeCursor } from "../src/db/orders.ts";
import { ONLY_PART } from "../src/tools/shared.ts";
import { asOwner, B, threeCompanies } from "./companies.ts";
import { callTool, connect, type Connection, connectNewUser, type ToolResult } from "./helpers.ts";
import { undoBeforeNextTest } from "./on-its-own.ts";

// list_orders and get_sales_summary, called over MCP with real tokens, as the
// three companies in companies.ts.

const SLOW = { timeout: 60_000 };

let a: Connection;
let b: Connection;
let c: Connection;

beforeAll(async () => {
	({ a, b, c } = await threeCompanies());
}, 90_000);

type Order = { orderNo: string; orderDate: string; customer: string; city: string; lines: number; total: number };
type Page = { orders: Order[]; nextCursor: string | null; matchingOrders: number; matchingTotal: number };
type Args = Record<string, unknown>;

function ok<T>(result: ToolResult): T {
	expect(result.isError, result.content[0]?.text).toBeUndefined();
	return result.structuredContent as T;
}
const list = async (who: Connection, args: Args = {}) => ok<Page>(await callTool(who.token, "list_orders", args));
const summarize = async (who: Connection, args: Args) => ok<Args & { rows: Args[] }>(await callTool(who.token, "get_sales_summary", args));

/** Follows nextCursor to the end, sending the filters only with the first call. */
async function everyPage(who: Connection, args: Args & { limit: number }): Promise<Page[]> {
	const pages = [await list(who, args)];
	for (let cursor = pages[0]?.nextCursor; cursor; cursor = pages.at(-1)?.nextCursor ?? null) {
		pages.push(await list(who, { limit: args.limit, cursor }));
		if (pages.length > 50) throw new Error("The cursor never ends.");
	}
	return pages;
}

const FIRST: Order = { orderNo: `${B}-1`, orderDate: "2026-03-10", customer: `${B} Shop`, city: `${B} Quetta`, lines: 2, total: 2300 };
const SECOND: Order = { orderNo: `${B}-2`, orderDate: "2026-04-15", customer: `${B} Mart`, city: `${B} Sialkot`, lines: 1, total: 1000 };

describe("list_orders", () => {
	it("lists company B's two orders, newest first, with their totals", SLOW, async () => {
		expect(await list(b)).toEqual({ orders: [SECOND, FIRST], nextCursor: null, matchingOrders: 2, matchingTotal: 3300 });
	});

	it("says beside the rows when they are only part of the list, so a model asks again instead of picking from them", SLOW, async () => {
		const say = async (args: Args) => (await callTool(b.token, "list_orders", args)).content[0]?.text;
		expect(await say({ limit: 1 })).toContain(ONLY_PART);
		expect(await say({})).not.toContain(ONLY_PART);
	});

	it("pages through every order once, newest first, and stops", SLOW, async () => {
		const pages = await everyPage(a, { limit: 30 });
		expect(pages.map((p) => p.orders.length)).toEqual([30, 30, 30, 30, 5]);
		const orders = pages.flatMap((p) => p.orders);
		expect(new Set(orders.map((o) => o.orderNo)).size).toBe(125);
		expect(orders.reduce((sum, o) => sum + o.total, 0)).toBeCloseTo(2902350, 2);
		const keys = orders.map((o) => `${o.orderDate} ${o.orderNo}`);
		expect(keys).toEqual([...keys].sort().reverse());
		// The totals describe the whole list on every page, not just that page.
		for (const page of pages) expect(page).toMatchObject({ matchingOrders: 125, matchingTotal: 2902350 });
	});

	it("doesn't skip or repeat orders from the same day, or when a new one arrives mid-way", SLOW, async () => {
		const add = (...numbers: string[]) =>
			asOwner((client) =>
				client.query(
					`INSERT INTO public.orders (org_id, customer_id, order_no, order_date)
					 SELECT org_id, customer_id, unnest($2::text[]), '2030-01-01' FROM public.customers WHERE org_id = $1 AND email = 'shop@b.example'`,
					[b.orgId, numbers],
				),
			);
		// Later tests count and add up company B's orders.
		undoBeforeNextTest(() => asOwner((client) => client.query("DELETE FROM public.orders WHERE org_id = $1 AND order_no LIKE 'T-%'", [b.orgId])));
		await add("T-1", "T-2", "T-3");
		const first = await list(b, { limit: 2, from: "2030-01-01" });
		expect(first.orders.map((o) => o.orderNo)).toEqual(["T-3", "T-2"]);
		await add("T-4"); // Belongs before the first page, so page two must not move.
		const second = await list(b, { limit: 2, cursor: first.nextCursor });
		expect(second.orders).toEqual([{ ...FIRST, orderNo: "T-1", orderDate: "2030-01-01", lines: 0, total: 0 }]);
		expect(second.nextCursor).toBeNull();
	});

	it("filters by period, customer and product, alone and together", SLOW, async () => {
		const [day, shop, saw, drill, both, none] = await Promise.all([
			list(b, { from: "2026-03-10", to: "2026-03-10" }),
			list(b, { customer: "SHOP" }),
			list(b, { product: "saw" }),
			list(b, { product: "drill" }),
			list(b, { product: "drill", from: "2026-04-01", customer: "mart" }),
			list(b, { product: "saw", customer: "mart" }),
		]);
		expect(day.orders).toEqual([FIRST]);
		expect(shop.orders).toEqual([FIRST]);
		// The whole order's lines and total, not only the line that matched.
		expect(saw).toMatchObject({ orders: [FIRST], matchingOrders: 1, matchingTotal: 2300 });
		expect(drill.orders).toEqual([SECOND, FIRST]);
		expect(both.orders).toEqual([SECOND]);
		expect(none).toEqual({ orders: [], nextCursor: null, matchingOrders: 0, matchingTotal: 0 });
	});

	it("treats % and _ in a filter as ordinary characters", SLOW, async () => {
		for (const customer of ["%", "_", "B_only"]) expect((await list(b, { customer })).orders, customer).toEqual([]);
	});

	it("keeps the filters from the cursor, and refuses different ones", SLOW, async () => {
		const pages = await everyPage(a, { limit: 10, customer: "al-noor" });
		expect(pages.length).toBeGreaterThan(1);
		for (const o of pages.flatMap((p) => p.orders)) expect(o.customer).toBe("Al-Noor Traders");
		expect(pages.flatMap((p) => p.orders)).toHaveLength(pages[0]?.matchingOrders ?? -1);

		const cursor = pages[0]?.nextCursor;
		expect((await list(a, { limit: 10, customer: "al-noor", cursor })).orders).toEqual(pages[1]?.orders);
		for (const changed of [{ customer: "karachi" }, { product: "bin" }, { from: "2026-01-01" }]) {
			const result = await callTool(a.token, "list_orders", { limit: 10, cursor, ...changed });
			expect(result.isError, JSON.stringify(changed)).toBe(true);
			expect(result.content[0]?.text).toContain("filters changed");
		}
	});

	it("refuses a broken cursor with advice, and any input it doesn't know", SLOW, async () => {
		for (const cursor of ["nonsense", "!!!", btoa("{}"), btoa(JSON.stringify({ orderDate: "2026-01-01", orderNo: "x", filters: { orgId: a.orgId } }))]) {
			const result = await callTool(b.token, "list_orders", { cursor });
			expect(result.isError, cursor).toBe(true);
			expect(result.content[0]?.text).toContain("cursor isn't valid");
		}
		for (const args of [{ limit: 51 }, { limit: 0 }, { from: "2026-02-30" }, { from: "2026-05-01", to: "2026-04-01" }, { customer: " " }, { orgId: a.orgId }, { sql: "SELECT 1" }]) {
			expect((await callTool(b.token, "list_orders", args)).isError, JSON.stringify(args)).toBe(true);
		}
	});

	it("never shows another company's orders", SLOW, async () => {
		expect(await list(c)).toMatchObject({ orders: [], matchingOrders: 0, matchingTotal: 0 });
		expect((await list(b, { customer: "al-noor" })).orders).toEqual([]);
		expect(JSON.stringify(await list(a, { limit: 50 }))).not.toContain(B);
	});

	it("refuses a cursor made for another company or another user", SLOW, async () => {
		const cursor = (await list(a, { limit: 1 })).nextCursor;
		// Someone else in A, and someone from A who is also in B.
		const person = await connectNewUser();
		await auth.api.addMember({ body: { userId: person.userId, organizationId: a.orgId, role: "member" } });
		await auth.api.addMember({ body: { userId: a.userId, organizationId: b.orgId, role: "member" } });
		const colleague = await connect({ signInAs: person, pickCompany: a.orgId });
		const aInB = await connect({ signInAs: a, pickCompany: b.orgId });

		const replies = await Promise.all([b, colleague, aInB].map((who) => callTool(who.token, "list_orders", { cursor })));
		for (const reply of replies) {
			expect(reply.isError).toBe(true);
			expect(reply.structuredContent).toBeUndefined();
			expect(reply.content[0]?.text).toContain("different connection");
		}
		// Reconnecting to the same company is the same person: their cursor still works.
		const again = await connect({ signInAs: a, pickCompany: a.orgId });
		expect((await list(again, { limit: 1, cursor })).orders).toEqual((await list(a, { limit: 1, cursor })).orders);
	});

	it("gives an edited cursor no more than a place in the caller's own list", SLOW, async () => {
		const fromA = decodeCursor((await list(a, { limit: 1 })).nextCursor ?? "") as Cursor;
		// A's newest order is in December, so the place is before all of B's orders.
		const edited = encodeCursor({ ...fromA, orgId: b.orgId, userId: b.userId });
		expect((await list(b, { cursor: edited })).orders).toEqual([SECOND, FIRST]);
	});

	it("puts no internal order ID in the cursor or the answer", SLOW, async () => {
		const page = await list(a, { limit: 1 });
		expect(Object.keys(decodeCursor(page.nextCursor ?? "") ?? {}).sort()).toEqual(["filters", "orderDate", "orderNo", "orgId", "userId"]);
		expect(Object.keys(page.orders[0] ?? {}).sort()).toEqual(["city", "customer", "lines", "orderDate", "orderNo", "total"]);
	});

	it("keeps names in any script intact in the cursor", () => {
		const cursor = { orgId: "org-a", userId: "user-1", orderDate: "2026-01-01", orderNo: "SO-1", filters: { customer: "النور 🛒" } };
		expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
	});

	it("stays small: a normal page under 6 KB, the largest under 15 KB", SLOW, async () => {
		const size = async (args: Args) => JSON.stringify(await callTool(a.token, "list_orders", args)).length;
		const [normal, largest] = await Promise.all([size({}), size({ limit: 50 })]);
		expect(normal).toBeLessThan(6_000);
		expect(largest).toBeLessThan(15_000);
	});
});

describe("get_sales_summary", () => {
	it("matches company B's figures worked out by hand", SLOW, async () => {
		const [month, product, customer] = await Promise.all(["month", "product", "customer"].map((groupBy) => summarize(b, { groupBy })));
		const totals = { totalOrders: 2, totalRevenue: 3300, revenueNotShown: 0, truncated: false };
		expect(month).toMatchObject({
			...totals,
			rows: [
				{ month: "2026-03", orders: 1, revenue: 2300 },
				{ month: "2026-04", orders: 1, revenue: 1000 },
			],
		});
		expect(product).toMatchObject({
			...totals,
			rows: [
				{ product: `${B} Drill`, category: `${B} Tools`, units_sold: 3, revenue: 2800 },
				{ product: `${B} Saw`, category: `${B} Tools`, units_sold: 1, revenue: 500 },
			],
		});
		expect(customer).toMatchObject({
			...totals,
			rows: [
				{ customer: `${B} Shop`, city: `${B} Quetta`, orders: 1, revenue: 2300 },
				{ customer: `${B} Mart`, city: `${B} Sialkot`, orders: 1, revenue: 1000 },
			],
		});
	});

	it("adds up to the same total however it is grouped, and agrees with list_orders", SLOW, async () => {
		const period = { from: "2026-07-01", to: "2026-09-30" };
		const [orders, ...groups] = await Promise.all([
			list(a, { ...period, limit: 1 }),
			...["month", "product", "customer"].map((groupBy) => summarize(a, { groupBy, ...period })),
		]);
		for (const group of groups) {
			expect(group).toMatchObject({ totalOrders: orders.matchingOrders, totalRevenue: orders.matchingTotal, revenueNotShown: 0 });
			expect(group.rows.reduce((sum, r) => sum + Number(r.revenue), 0)).toBeCloseTo(orders.matchingTotal, 2);
		}
	});

	it("still gives the full total when rows are cut off, and says what is missing", SLOW, async () => {
		const cut = await callTool(a.token, "get_sales_summary", { groupBy: "product", limit: 2 });
		const summary = ok<{ rows: Args[]; revenueNotShown: number }>(cut);
		expect(summary).toMatchObject({ totalOrders: 125, totalRevenue: 2902350, truncated: true });
		expect(summary.rows).toHaveLength(2);
		const shown = summary.rows.reduce((sum, r) => sum + Number(r.revenue), 0);
		expect(summary.revenueNotShown).toBeCloseTo(2902350 - shown, 2);
		expect(cut.content[0]?.text).toContain("Raise limit");

		const months = await callTool(a.token, "get_sales_summary", { groupBy: "month", limit: 3 });
		expect(months.content[0]?.text).toContain("earliest months");
	});

	it("says when a period or a company is empty", SLOW, async () => {
		const [period, company] = await Promise.all([
			callTool(b.token, "get_sales_summary", { groupBy: "month", from: "2020-01-01", to: "2020-12-31" }),
			callTool(c.token, "get_sales_summary", { groupBy: "customer" }),
		]);
		expect(period.content[0]?.text).toContain("orders run from 2026-03-10 to 2026-04-15");
		expect(ok(period)).toMatchObject({ rows: [], totalOrders: 0, totalRevenue: 0, revenueNotShown: 0 });
		expect(company.content[0]?.text).toContain("no orders yet");
	});

	it("never adds in another company's sales, and refuses input it doesn't know", SLOW, async () => {
		for (const groupBy of ["month", "product", "customer"]) {
			expect(JSON.stringify(await summarize(a, { groupBy })), groupBy).not.toContain(B);
			expect(await summarize(a, { groupBy }), groupBy).toMatchObject({ totalOrders: 125, totalRevenue: 2902350 });
		}
		for (const args of [{}, { groupBy: "city" }, { groupBy: "month", companyId: a.orgId }, { groupBy: "month", limit: 51 }, { groupBy: "month", from: "2026-05-01", to: "2026-04-01" }]) {
			expect((await callTool(b.token, "get_sales_summary", args)).isError, JSON.stringify(args)).toBe(true);
		}
	});
});
