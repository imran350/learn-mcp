import { env, withEnv } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { auth } from "../src/auth/index.ts";
import { DIMENSIONS } from "../src/search/embeddings.ts";
import { addPolicy, asOwner } from "./companies.ts";
import { callingDirectly, callTool, connect, type Connection, connectNewUser, EMPTY_CACHE, type ToolResult } from "./helpers.ts";
import { logOf } from "./logs.ts";

// add_policy_document, called over MCP with real tokens: who may save a policy,
// what a new version replaces, and that a failure leaves the old one whole.
// How a text is split, and each limit, is in test/unit/policy-text.test.ts.

const SLOW = { timeout: 60_000 };

let admin: Connection;
/** In the admin's company, as a member. */
let member: Connection;
/** Another company's admin. It has documents with the same IDs. */
let other: Connection;

const OTHERS = ["1. The other company gives 1% off.", "2. The other company never gives credit."];

beforeAll(async () => {
	admin = await connectNewUser();
	other = await connectNewUser();
	const person = await connectNewUser();
	await auth.api.addMember({ body: { userId: person.userId, organizationId: admin.orgId, role: "member" } });
	member = await connect({ signInAs: person, pickCompany: admin.orgId });
	await asOwner(async (client) => {
		for (const id of ["discounts", "returns", "kept"]) await addPolicy(client, other.orgId, id, OTHERS);
	});
}, 90_000);

afterEach(() => vi.restoreAllMocks());

const said = (reply: ToolResult) => reply.content[0]?.text ?? "";
const add = (who: Connection, document: string, text: string) => callTool(who.token, "add_policy_document", { document, text });
const search = async (who: Connection, question: string) =>
	(await callTool(who.token, "search_sales_policy", { question })).structuredContent as { abstained: boolean; passages: { document: string; title: string; line: number; text: string }[] };

/** Every rule a company has, as the database's owner sees it. */
const saved = (who: Connection, document?: string) =>
	asOwner(async (client) => {
		const { rows } = await client.query(
			`SELECT p.document_id AS document, d.title, d.updated_by, p.line, p.content FROM public.policy_passages p JOIN public.policy_documents d USING (org_id, document_id)
			  WHERE p.org_id = $1 AND ($2::text IS NULL OR p.document_id = $2) ORDER BY 1, 4`,
			[who.orgId, document ?? null],
		);
		return rows as { document: string; title: string; updated_by: string | null; line: number; content: string }[];
	});

describe("an admin", () => {
	it("adds a document, one passage per rule, and everyone in the company can find it at once", SLOW, async () => {
		const reply = await add(admin, "discounts", "# Discounts for shops\n\n1. New customers get 15% off.\n2. Mosques get 10% off,\n   but not on spices.\n");
		expect(reply.isError, said(reply)).toBeUndefined();
		expect(reply.structuredContent).toEqual({ document: "discounts", title: "Discounts for shops", rules: 2, previousRules: null });
		expect(said(reply)).toContain("Saved \"Discounts for shops\" as discounts, with 2 rules. It is a new document");

		const by = { document: "discounts", title: "Discounts for shops", updated_by: admin.userId };
		expect(await saved(admin)).toEqual([
			{ ...by, line: 3, content: "1. New customers get 15% off." },
			{ ...by, line: 4, content: "2. Mosques get 10% off, but not on spices." },
		]);
		expect((await search(member, "What do mosques get off?")).passages[0]).toMatchObject({ document: "discounts", line: 4 });
	});

	it("replaces the whole document, and nothing else", SLOW, async () => {
		await add(admin, "returns", "# Returns\n1. Opened tins come back within 7 days.\n2. Unopened crates come back within 30 days.\n3. We collect them for free.");
		await add(admin, "kept", "# Kept\n1. Pallets stay ours.");
		const [others, kept] = [await saved(other), await saved(admin, "kept")];
		expect((await search(admin, "opened tins")).passages[0]?.text).toContain("Opened tins");

		const reply = await add(admin, "returns", "# Returns 2027\n\n1. Nothing comes back.");
		expect(reply.structuredContent).toEqual({ document: "returns", title: "Returns 2027", rules: 1, previousRules: 3 });
		expect(said(reply)).toContain("It replaced the version with 3 rules, which is gone.");
		expect(await saved(admin, "returns")).toEqual([{ document: "returns", title: "Returns 2027", updated_by: admin.userId, line: 3, content: "1. Nothing comes back." }]);
		// No search finds the old rules any more.
		expect(await search(admin, "opened tins")).toMatchObject({ abstained: true });
		expect(await saved(admin, "kept")).toEqual(kept);
		expect(await saved(other)).toEqual(others);
	});

	it("can send the same document again: nothing changes", SLOW, async () => {
		const text = "# Twice\n1. One rule.\n2. Another rule.";
		await add(admin, "twice", text);
		const before = await saved(admin, "twice");
		expect((await add(admin, "twice", text)).structuredContent).toMatchObject({ rules: 2, previousRules: 2 });
		expect(await saved(admin, "twice")).toEqual(before);
	});
});

describe("a document that can't be saved", () => {
	const OLD = "# Delivery\n1. We deliver on Mondays.";
	const long = (rules: number, length: number) => ["# Long", ...Array.from({ length: rules }, (_, i) => `${i + 1}. `.padEnd(length, "x"))].join("\n");

	it.each([
		["too many characters", long(30, 700), "This document is too large: it has 21036 characters, and the most is 20000. Save it as several documents"],
		["too many rules", long(101, 50), "This document is too large: it has 101 rules, and the most is 100. Save it as several documents"],
		["a rule that is too long", long(1, 1_200), "The rule on line 2 is too long: it has 1200 characters, and the most is 1000."],
		["no numbered rules", "# Delivery\nWe deliver on Mondays.", "Line 2 isn't part of a numbered rule"],
		["no title", "1. We deliver on Mondays.", "There is no title."],
	])("because of %s: a clear error, the model isn't asked, and the old version stays", SLOW, async (_what, text, message) => {
		await add(admin, "delivery", OLD);
		const before = await saved(admin, "delivery");
		const { result, asked } = await withModel(answer, () => add(admin, "delivery", text));
		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
		expect(said(result)).toContain(`Nothing was saved. ${message}`);
		expect(asked).toEqual([]);
		expect(await saved(admin, "delivery")).toEqual(before);
	});

	it("because its ID isn't a plain name", SLOW, async () => {
		for (const document of ["Credit Terms", "credit_terms", "../discounts", "discounts-", "", "x".repeat(65)]) {
			const reply = await add(admin, document, OLD);
			expect(reply.isError, document).toBe(true);
			expect(said(reply), document).toContain("document");
		}
		expect((await saved(admin)).filter((p) => /credit|\.|-$|xx/i.test(p.document))).toEqual([]);
	});
});

describe("a member", () => {
	it("is refused before anything else, whatever the document, and the model isn't asked", SLOW, async () => {
		const before = await saved(admin);
		const texts = ["# Discounts\n1. Everything is free.", "x".repeat(30_000), "No rules."];
		const { result: replies, asked } = await withModel(answer, async () => {
			const all: ToolResult[] = [];
			for (const text of texts) all.push(await add(member, "discounts", text));
			return all;
		});
		for (const reply of replies) {
			expect(reply.isError).toBe(true);
			expect(reply.structuredContent).toBeUndefined();
			expect(said(reply)).toBe("Forbidden (403): only company admins can add or replace sales policies. You are a member of this company, so nothing was done. Ask one of its admins.");
		}
		expect(asked).toEqual([]);
		expect(await saved(admin)).toEqual(before);
	});
});

/** As bge-m3 answers: 1,024 long numbers for each text. */
const answer = async (texts: string[]): Promise<unknown> => ({ data: texts.map(() => Array.from({ length: DIMENSIONS }, () => Math.random() - 0.5)) });

/** Runs `run` with the real model's name, `model` in its place, and a count of the connections opened. */
async function withModel<T>(model: (texts: string[]) => Promise<unknown>, run: () => Promise<T>) {
	const working = env.HYPERDRIVE.connectionString;
	let opened = 0;
	const HYPERDRIVE = {
		get connectionString() {
			opened++;
			return working;
		},
	};
	const asked: string[][] = [];
	const AI = { run: (_name: string, { text }: { text: string[] }) => (asked.push(text), model(text)) };
	const result = await (withEnv({ ...env, HYPERDRIVE, AI, EMBEDDER: "workers-ai", SETTINGS_CACHE: EMPTY_CACHE }, () => callingDirectly(run)) as Promise<T>);
	return { result, asked, opened };
}

describe("with the real model's part played by a stand-in", () => {
	it("saves the largest document that is allowed, 50 rules to a request", SLOW, async () => {
		const text = ["# Largest", ...Array.from({ length: 100 }, (_, i) => `${i + 1}. `.padEnd(198, "x"))].join("\n");
		expect(text.length).toBeGreaterThan(19_900);
		// A company of its own: the other tests here search with the test embedder.
		const large = await connectNewUser();
		const { result, asked } = await withModel(answer, () => add(large, "largest", text));
		expect(result.isError, said(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ rules: 100 });
		expect(asked.map((texts) => texts.length)).toEqual([50, 50]);
		expect(await saved(large)).toHaveLength(100);
	});

	it("keeps the old version when the model fails half-way, and never opens the company's data", SLOW, async () => {
		await add(admin, "opening", "# Opening\n1. We open at nine.");
		const before = await saved(admin, "opening");
		const text = ["# Opening", ...Array.from({ length: 60 }, (_, i) => `${i + 1}. A secret rule.`)].join("\n");
		let calls = 0;
		const failing = (texts: string[]) => (++calls === 1 ? answer(texts) : Promise.reject(new Error("key hunter2 was refused")));
		let reply: ToolResult | undefined;
		let opened = 0;
		const { lines, raw } = await logOf(async () => {
			({ result: reply, opened } = await withModel(failing, () => add(admin, "opening", text)));
		});
		expect(calls).toBe(2);
		expect(reply?.isError).toBe(true);
		expect(said(reply as ToolResult)).toBe(
			"add_policy_document could not use the embedding model. Either the whole new version was saved or nothing changed, so it is safe to send the same document again. If it fails again, tell the user to try later.",
		);
		// The one connection that looks up which database is the company's.
		expect(opened).toBe(1);
		expect(lines).toMatchObject([{ tool: "add_policy_document", outcome: "failed", code: "EmbeddingError" }]);
		expect(raw).not.toMatch(/hunter2|secret rule/);
		expect(await saved(admin, "opening")).toEqual(before);
	});
});

it("keeps the old version when the database fails after it was deleted: it is one transaction", SLOW, async () => {
	await add(admin, "credit", "# Credit\n1. Everyone pays at once.");
	const before = await saved(admin, "credit");
	const send = Client.prototype.query as (...args: unknown[]) => unknown;
	const sent: string[] = [];
	const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, sql: unknown, ...rest: unknown[]) {
		if (typeof sql === "string") sent.push(sql.trim());
		if (typeof sql === "string" && sql.includes("INSERT INTO public.policy_passages")) return Promise.reject(new Error("The connection dropped."));
		return send.call(this, sql, ...rest);
	} as never);
	const reply = await (withEnv({ ...env }, () => callingDirectly(() => add(admin, "credit", "# Credit\n1. Everyone gets 90 days."))) as Promise<ToolResult>);
	spy.mockRestore();
	expect(reply.isError).toBe(true);
	expect(said(reply)).toContain("add_policy_document could not reach the database. Either the whole new version was saved or nothing changed");
	// The old version really had been deleted by then, in the same transaction.
	const deleted = sent.findIndex((sql) => sql.startsWith("DELETE FROM public.policy_documents"));
	expect(sent.slice(0, deleted).filter((sql) => /^(BEGIN|COMMIT|ROLLBACK)/.test(sql)).at(-1)).toBe("BEGIN");
	expect(sent.at(-1)).toBe("ROLLBACK");
	expect(await saved(admin, "credit")).toEqual(before);
});

it("two admins who replace the same document at the same moment leave one whole version", SLOW, async () => {
	const version = (n: number) => ["# Race", ...Array.from({ length: n }, (_, i) => `${i + 1}. Version ${n}.`)].join("\n");
	const replies = await Promise.all([1, 2, 3, 4].map((n) => add(admin, "race", version(n))));
	expect(replies.filter((r) => r.isError).map(said)).toEqual([]);
	const rules = await saved(admin, "race");
	expect(rules.map((r) => r.content)).toEqual(rules.map((_, i) => `${i + 1}. Version ${rules.length}.`));
	// Each one but the first saw a version before it.
	expect(replies.filter((r) => r.structuredContent?.previousRules === null)).toHaveLength(1);
});
