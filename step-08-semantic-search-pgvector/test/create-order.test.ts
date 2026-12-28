import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { auth } from "../src/auth/index.ts";
import type { TenantDb } from "../src/db/client.ts";
import { createOrder, type SavedOrder } from "../src/db/create-order.ts";
import { B, forShared, threeCompanies } from "./companies.ts";
import { callMcp, callTool, connect, type Connection, connectNewUser, type ToolResult } from "./helpers.ts";

// create_order, called over MCP with real tokens, as the companies in
// companies.ts. B sells a Drill (1000) and a Saw (500) to a Shop and a Mart.

const SLOW = { timeout: 60_000 };
const TODAY = () => new Date().toISOString().slice(0, 10);

let a: Connection;
let b: Connection;

beforeAll(async () => {
	({ a, b } = await threeCompanies());
}, 90_000);

type Args = Record<string, unknown>;
const newId = () => crypto.randomUUID();
const order = (more: Args = {}): Args => ({ customer: "shop@b.example", items: [{ product: `${B} Drill`, quantity: 2 }], requestId: newId(), ...more });
const create = (who: Connection, args: Args) => callTool(who.token, "create_order", args);
const textOf = (result: ToolResult) => result.content[0]?.text ?? "";

function saved(result: ToolResult): { created: boolean; order: SavedOrder } {
	expect(result.isError, textOf(result)).toBeUndefined();
	return result.structuredContent as { created: boolean; order: SavedOrder };
}

/** Looks at the database directly, as its owner. */
async function sql(text: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
	const client = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
	// Closing the socket can emit an "error" event. A query that really fails still rejects.
	client.on("error", () => {});
	await client.connect();
	try {
		return (await client.query(text, params)).rows;
	} finally {
		await client.end();
	}
}
const orderCount = async (who: Connection) => (await sql("SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1", [who.orgId]))[0]?.n as number;

describe("create_order saves one complete order", () => {
	it("with catalog prices, today's date, a number, and the user who made it", SLOW, async () => {
		const result = saved(
			await create(b, order({ customer: "SHOP@b.example", items: [{ product: `${B} drill`, quantity: 2 }, { product: `${B} Saw`, quantity: 3 }] })),
		);
		expect(result.created).toBe(true);
		expect(result.order).toMatchObject({
			orderDate: TODAY(),
			customer: `${B} Shop`,
			city: `${B} Quetta`,
			total: 3500,
			items: [
				{ product: `${B} Drill`, quantity: 2, unitPrice: 1000, lineTotal: 2000 },
				{ product: `${B} Saw`, quantity: 3, unitPrice: 500, lineTotal: 1500 },
			],
		});
		expect(result.order.orderNo).toMatch(new RegExp(`^SO-${TODAY().slice(0, 4)}-\\d{4}$`));
		expect(await sql("SELECT created_by FROM public.orders WHERE org_id = $1 AND order_no = $2", [b.orgId, result.order.orderNo])).toEqual([
			{ created_by: b.userId },
		]);
		// The other tools see it straight away.
		const listed = await callTool(b.token, "list_orders", { limit: 50 });
		expect(listed.structuredContent?.orders).toContainEqual(expect.objectContaining({ orderNo: result.order.orderNo, lines: 2, total: 3500 }));
	});

	it("numbered after the company's own highest number for that year", SLOW, async () => {
		const args = { customer: "Al-Noor Traders", items: [{ product: "Steel Shelf Unit (5-tier)", quantity: 1 }] };
		// The demo data ends at SO-2026-0125. No other year has any.
		expect(saved(await create(a, order({ ...args, orderDate: "2026-12-01" }))).order.orderNo).toBe("SO-2026-0126");
		expect(saved(await create(a, order({ ...args, orderDate: "2025-12-31" }))).order.orderNo).toBe("SO-2025-0001");
	});

	it("at the price of that moment, which a later catalog change doesn't touch", SLOW, async () => {
		const unsold = order({ items: [{ product: `${B} Unsold`, quantity: 1 }] });
		expect(saved(await create(b, unsold)).order.total).toBe(50);
		await sql("UPDATE public.products SET list_price = 75.25 WHERE org_id = $1 AND name = $2", [b.orgId, `${B} Unsold`]);
		expect(saved(await create(b, unsold)).order.total).toBe(50);
		expect(saved(await create(b, { ...unsold, requestId: newId() })).order.total).toBe(75.25);
	});

	it("or nothing at all: if the lines fail, the order goes too", SLOW, async () => {
		const before = await orderCount(b);
		const requestId = newId();
		let headerSaved = false;
		const failing = forShared(
			b,
			(db) => {
				const failsOnLines: TenantDb = {
					...db,
					companyQuery: async <Row extends Record<string, unknown>>(text: string, params?: unknown[]) => {
						if (text.includes("INSERT INTO public.order_items")) throw new Error("lines failed");
						const rows = await db.companyQuery<Row>(text, params);
						if (text.includes("INSERT INTO public.orders")) headerSaved = rows.length === 1;
						return rows;
					},
				};
				return createOrder(failsOnLines, b.userId, { customer: "shop@b.example", items: [{ product: `${B} Drill`, quantity: 1 }], requestId });
			},
			{ write: true },
		);
		await expect(failing).rejects.toThrow("lines failed");
		expect(headerSaved).toBe(true);
		expect(await orderCount(b)).toBe(before);
		// The same requestId is free again, so the retry works.
		expect(saved(await create(b, order({ requestId }))).created).toBe(true);
	});
});

describe("create_order never makes a duplicate", () => {
	it("returns the first order when a call is repeated", SLOW, async () => {
		const args = order();
		const first = saved(await create(b, args));
		const before = await orderCount(b);
		const again = await create(b, args);
		expect(saved(again)).toEqual({ created: false, order: first.order });
		expect(textOf(again)).toContain("already existed");
		// The customer's name instead of their email is still the same order.
		expect(saved(await create(b, { ...args, customer: `${B} Shop` })).created).toBe(false);
		expect(await orderCount(b)).toBe(before);
	});

	it("makes one order from five identical calls at the same moment", SLOW, async () => {
		const before = await orderCount(b);
		const args = order();
		const results = (await Promise.all(Array.from({ length: 5 }, () => create(b, args)))).map(saved);
		expect(results.filter((r) => r.created)).toHaveLength(1);
		expect(new Set(results.map((r) => r.order.orderNo)).size).toBe(1);
		expect(await orderCount(b)).toBe(before + 1);
	});

	it("gives five different orders at the same moment five numbers in a row", SLOW, async () => {
		const results = (await Promise.all(Array.from({ length: 5 }, () => create(b, order({ orderDate: "2024-06-01" }))))).map(saved);
		expect(results.map((r) => r.order.orderNo).sort()).toEqual([1, 2, 3, 4, 5].map((n) => `SO-2024-000${n}`));
	});

	it("refuses the same requestId with different details, and leaves the first order alone", SLOW, async () => {
		const args = order({ orderDate: "2026-05-05" });
		const first = saved(await create(b, args));
		const before = await orderCount(b);
		const changes = [
			{ customer: "mart@b.example" },
			{ items: [{ product: `${B} Drill`, quantity: 3 }] },
			{ items: [{ product: `${B} Drill`, quantity: 2 }, { product: `${B} Saw`, quantity: 1 }] },
			{ orderDate: "2026-05-06" },
		];
		await Promise.all(
			changes.map(async (changed) => {
				const result = await create(b, { ...args, ...changed });
				expect(result.isError, JSON.stringify(changed)).toBe(true);
				expect(textOf(result)).toContain(`already made order ${first.order.orderNo}`);
				expect(textOf(result)).toContain("new requestId");
			}),
		);
		expect(await orderCount(b)).toBe(before);
		expect(saved(await create(b, args)).order).toEqual(first.order);
	});
});

describe("create_order explains what to fix, and saves nothing", () => {
	/** Makes these calls to B. Expects each to be refused with its words, and B to have no new order. */
	async function refused(...calls: [args: Args, ...words: string[]][]): Promise<void> {
		const before = await orderCount(b);
		await Promise.all(
			calls.map(async ([args, ...words]) => {
				const result = await create(b, args);
				expect(result.isError, JSON.stringify(args)).toBe(true);
				expect(result.structuredContent).toBeUndefined();
				for (const word of words) expect(textOf(result)).toContain(word);
			}),
		);
		expect(await orderCount(b)).toBe(before);
	}

	it("for an unknown customer or product, with similar names of its own", SLOW, async () => {
		await refused(
			[order({ customer: "Shop" }), 'No customer has the name or email "Shop"', `${B} Shop`],
			[order({ items: [{ product: "Drill", quantity: 1 }] }), 'No product is called "Drill"', `Similar names: ${B} Drill`],
			[order({ customer: "zzz" }), "quiet_customers"],
		);
	});

	it("for a repeated product, or a name two customers share", SLOW, async () => {
		await sql(
			"INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, 'Twin Store', 'one@twin.example', 'Hub'), ($1, 'Twin Store', 'two@twin.example', 'Hub')",
			[b.orgId],
		);
		await refused(
			[order({ items: [{ product: `${B} Drill`, quantity: 1 }, { product: `${B} DRILL`, quantity: 2 }] }), "on the order twice"],
			[order({ customer: "Twin Store" }), "one@twin.example", "two@twin.example", "Ask the user which one"],
		);
		expect(saved(await create(b, order({ customer: "two@twin.example" }))).order.customer).toBe("Twin Store");
	});

	it("for a price, company or user the caller tries to set, and any bad value", SLOW, async () => {
		const item = { product: `${B} Drill`, quantity: 1 };
		const badValues = [
			order({ items: [{ ...item, unitPrice: 1 }] }),
			order({ total: 1 }),
			order({ orgId: a.orgId }),
			order({ createdBy: a.userId }),
			order({ items: [] }),
			order({ items: Array.from({ length: 51 }, (_, i) => ({ product: `P${i}`, quantity: 1 })) }),
			order({ items: [{ ...item, quantity: 0 }] }),
			order({ items: [{ ...item, quantity: 1.5 }] }),
			order({ items: [{ ...item, quantity: 100_001 }] }),
			order({ customer: "  " }),
			order({ orderDate: "2026-02-30" }),
			order({ requestId: undefined }),
		];
		await refused(
			...badValues.map((args): [Args] => [args]),
			[order({ requestId: "short" }), "8 to 64"],
			[order({ orderDate: "2999-01-01" }), "orderDate must be between", "Nothing was saved"],
			[order({ orderDate: "1999-12-31" }), "orderDate must be between"],
			[order({ customer: "x'; DROP TABLE public.orders; --" }), "No customer has the name"],
		);
	});
});

describe("create_order stays inside the caller's company", () => {
	it("can't use another company's customer or product, and doesn't reveal that they exist", SLOW, async () => {
		for (const [field, real, unreal] of [
			["customer", "orders@alnoor-traders.example", "orders@nobody-anywhere.example"],
			["product", "Steel Shelf Unit (5-tier)", "Qteel Qhelf Qnit (5-tier)"],
		] as const) {
			const ask = async (name: string) => textOf(await create(b, field === "customer" ? order({ customer: name }) : order({ items: [{ product: name, quantity: 1 }] })));
			const [theirs, nobodys] = [await ask(real), await ask(unreal)];
			expect(theirs).toContain("No order was created");
			// Word for word the same reply, apart from the name that was asked for.
			expect(theirs.replace(real, "X")).toBe(nobodys.replace(unreal, "X"));
		}
	});

	it("keeps request IDs apart between companies and between users", SLOW, async () => {
		const requestId = newId();
		const inB = saved(await create(b, order({ requestId })));
		const inA = saved(await create(a, { customer: "Al-Noor Traders", items: [{ product: "Steel Shelf Unit (5-tier)", quantity: 1 }], requestId }));
		expect([inB.created, inA.created]).toEqual([true, true]);
		expect(inA.order.customer).toBe("Al-Noor Traders");
	});

	it("works for a member, under their own user ID, until they are removed", SLOW, async () => {
		const person = await connectNewUser();
		await auth.api.addMember({ body: { userId: person.userId, organizationId: b.orgId, role: "member" } });
		const member = await connect({ signInAs: person, pickCompany: b.orgId });
		const requestId = newId();
		await create(b, order({ requestId }));
		const mine = saved(await create(member, order({ requestId })));
		expect(mine.created).toBe(true); // Not the admin's order with the same requestId.
		expect(await sql("SELECT created_by FROM public.orders WHERE org_id = $1 AND order_no = $2", [b.orgId, mine.order.orderNo])).toEqual([
			{ created_by: person.userId },
		]);

		await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(person.userId, b.orgId).run();
		const before = await orderCount(b);
		expect((await callMcp(member.token, 1, "tools/call", { name: "create_order", arguments: order() })).status).toBe(403);
		expect(await orderCount(b)).toBe(before);
	});

	it("is what the consent page tells the user they are allowing", () => {
		expect(b.consentHtml).toMatch(/Read this company(&#39;|')s sales data, create orders and, if you(&#39;|')re an admin, change its settings and members/);
	});
});
