import { env, withEnv } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth } from "../src/auth/index.ts";
import { addPolicy, asOwner, B, forShared, termOf, threeCompanies } from "./companies.ts";
import { callingDirectly, callTool, connect, type Connection, EMPTY_CACHE, type ToolResult } from "./helpers.ts";
import { playbookOf } from "./playbooks.ts";
import { allReads } from "./tool-calls.ts";

// THE QUERY CHECK: does each tool's own SQL keep to one company, without help?
//
// Row-level security hides a query's missing company filter, so the data matrix
// can't see it. That matters: the filter is the first guard and the policy the
// second, and with a silent hole in one, a mistake in the other leaks. So this
// runs the real tools as the branch owner. Neon gives that role BYPASSRLS, so
// the policies are off and only the SQL is left. Every reply must be exactly
// what the Worker's own role gets.

const SLOW = { timeout: 120_000 };

let a: Connection;
let b: Connection;
let c: Connection;

beforeAll(async () => {
	({ a, b, c } = await threeCompanies());
	await asOwner((client) => client.query("INSERT INTO public.company_settings (org_id, currency) VALUES ($1, 'EUR')", [a.orgId]));
}, 90_000);

/** Runs `run` with the Worker's database connection swapped for the owner's. */
async function asBypassingOwner<T>(run: () => Promise<T>): Promise<T> {
	let connections = 0;
	const HYPERDRIVE = {
		get connectionString() {
			connections++;
			return env.TEST_OWNER_DATABASE_URL;
		},
	};
	const result = await (withEnv({ ...env, HYPERDRIVE, SETTINGS_CACHE: EMPTY_CACHE }, () => callingDirectly(run)) as Promise<T>);
	// Otherwise this would quietly test the connector again.
	expect(connections, "the owner's connection was never used").toBeGreaterThan(0);
	return result;
}

describe("query check: every tool, with row-level security out of the way", () => {
	it("really is out of the way for the owner, and not for the connector", SLOW, async () => {
		const companies = () => forShared(b,(db) => db.catalogQuery("SELECT count(DISTINCT org_id)::int AS n FROM public.orders"));
		expect(await companies()).toEqual([{ n: 1 }]);
		expect(((await asBypassingOwner(companies))[0] as { n: number }).n).toBeGreaterThanOrEqual(3);
	});

	it("gives every read tool the same reply", SLOW, async () => {
		const people = { a, b, c };
		const expected = await allReads(people);
		const replies = await asBypassingOwner(() => allReads(people));
		const different = replies.filter((r, i) => JSON.stringify(r.reply) !== JSON.stringify(expected[i]?.reply));
		expect(different.map((r) => `${r.call} -> ${r.reply.content[0]?.text.slice(0, 200)}`)).toEqual([]);
	});

	it("keeps update_company_settings to the caller's own row", SLOW, async () => {
		const currency = async (who: Connection) => (await callTool(who.token, "get_company_settings", {})).structuredContent?.currency;
		await asBypassingOwner(async () => {
			expect((await callTool(b.token, "update_company_settings", { currency: "PKR" })).isError).toBeUndefined();
			expect([await currency(a), await currency(b), await currency(c)]).toEqual(["EUR", "PKR", null]);
		});
	});

	it("keeps update_company_playbook, and the skill made from it, to the caller's own row", SLOW, async () => {
		const mine = ["Only A says this."];
		await asBypassingOwner(async () => {
			expect((await callTool(a.token, "update_company_playbook", { productTerms: mine })).structuredContent?.previous).toMatchObject({ productTerms: [] });
			const terms = [];
			for (const who of [a, b, c]) terms.push((await playbookOf(who.token)).saved.productTerms);
			expect(terms).toEqual([mine, [termOf(B)], []]);
			// Company B's own change doesn't start from, or touch, the row above.
			expect((await callTool(b.token, "update_company_playbook", { monthlyTarget: 7 })).structuredContent).toMatchObject({ monthlyTarget: 7, productTerms: [termOf(B)] });
			expect((await playbookOf(a.token)).saved).toMatchObject({ monthlyTarget: null, productTerms: mine });
		});
	});

	it("keeps add_policy_document to the caller's own document, also when another company uses the same ID", SLOW, async () => {
		await asOwner((client) => addPolicy(client, a.orgId, "discounts", ["1. New customers get 15% off.", "2. Schools get 10% off."]));
		const saved = (who: Connection) =>
			asOwner(async (client) => (await client.query("SELECT document_id, line, content FROM public.policy_passages WHERE org_id = $1 ORDER BY 1, 2", [who.orgId])).rows);
		const before = await saved(a);
		expect(before).toHaveLength(2);
		const reply = await asBypassingOwner(() => callTool(b.token, "add_policy_document", { document: "discounts", text: "# Discounts\n1. Nobody gets a discount." }));
		// Company B's old version had two rules too. Company A's aren't counted, and are still there.
		expect(reply.structuredContent).toEqual({ document: "discounts", title: "Discounts", rules: 1, previousRules: 2 });
		expect(await saved(a)).toEqual(before);
		expect((await saved(b)).filter((p) => p.document_id === "discounts")).toEqual([{ document_id: "discounts", line: 2, content: "1. Nobody gets a discount." }]);
		expect(await saved(c)).toEqual([]);
	});

	it("gives create_order the same reply", SLOW, async () => {
		const drill = { customer: "shop@b.example", items: [{ product: "B-only Drill", quantity: 2 }] };
		const shelf = { customer: "Al-Noor Traders", items: [{ product: "Steel Shelf Unit (5-tier)", quantity: 1 }] };
		const order = (who: Connection, year: number, requestId: string, args: Record<string, unknown>) =>
			callTool(who.token, "create_order", { ...args, orderDate: `${year}-06-01`, requestId });

		// The same person in both companies, using one request ID for both.
		await auth.api.addMember({ body: { userId: b.userId, organizationId: a.orgId, role: "member" } });
		const bInA = await connect({ signInAs: b, pickCompany: a.orgId });

		/** A year's orders: A first, so a number taken from the wrong company shows. */
		const inYear = async (year: number) => {
			const replies: ToolResult[] = [
				await order(bInA, year, `check-${year}`, shelf),
				await order(bInA, year, `other-${year}`, shelf),
				await order(b, year, `check-${year}`, drill),
				await order(b, year, `check-${year}`, drill),
				await order(b, year, `wrong-${year}`, { ...drill, customer: "Al-Noor Traders" }),
				await order(b, year, `wrong-${year}`, { ...drill, items: shelf.items }),
				// Words that match names of its own and of A's, for the suggestions.
				await order(b, year, `wrong-${year}`, { ...drill, customer: "Shop Mart Traders" }),
				await order(b, year, `wrong-${year}`, { ...drill, items: [{ product: "Drill Tape Shelf", quantity: 1 }] }),
			];
			return replies.map((r) => JSON.stringify(r).replaceAll(String(year), "YEAR"));
		};
		const expected = await inYear(2021);
		expect(expected[2]).toContain("SO-YEAR-0001");
		expect(await asBypassingOwner(() => inYear(2022))).toEqual(expected);
	});
});
