import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "../../src/auth/index.ts";
import { SKILL_NAMES, TOOL_NAMES, type ToolName } from "../../src/call-log.ts";
import { forTenant, type TenantDb, type TenantOptions } from "../../src/db/client.ts";
import { decodeCursor, encodeCursor } from "../../src/db/orders.ts";
import { tenantKey } from "../../src/tenant/names.ts";
import { WIDGETS } from "../../src/widgets/names.ts";
import { PAGE_HTML, pageUri } from "../../src/widgets/pages.ts";
import { embeddingsOf, returnsOf, termOf } from "../companies.ts";
import { callMcp, callTool, connect, type Connection, connectNewUser, decodeClaims, EMPTY_CACHE, openBrowser, refresh, type ToolResult } from "../helpers.ts";
import { partOfTest, undoBeforeNextTest } from "../on-its-own.ts";
import { askMcp, playbookOf } from "../playbooks.ts";
import { type Entry, PLAYBOOK, REVIEW } from "../skill-files.ts";
import { allReads, each, READS, VALID, WRITES } from "../tool-calls.ts";
import { asOwnerOf, authDb, BYPASSING, type Company, fingerprint, inSuite, requestOf, secretsIn, type Tier, twoCompanies, withBindings } from "./two-companies.ts";

// THE CROSS-TENANT SUITE: act as one company, and try to reach another one
// through every tool, resource and prompt. Every attempt must fail.
//
// Everything runs twice: the shared-tier company attacking the enterprise one,
// and the other way round. Step 07's TENANCY.md, "Test results", has the outcome.
//
// One mistake this suite can't see: a tool that forgets its company filter,
// because row-level security hides it. test/query-check.test.ts finds that one.

const SLOW = { timeout: 180_000 };

let companies: Record<Tier, Company>;
beforeAll(async () => {
	companies = await inSuite(twoCompanies);
}, 90_000);

const attempts: Record<string, number> = {};
afterAll(() => console.log("Cross-tenant attempts, all refused:", attempts));

const text = (value: unknown) => JSON.stringify(value);
const said = (reply: ToolResult) => reply.content[0]?.text ?? "";
/** The rules that addMarkedCompany() gives a company with this marker. */
const rulesOf = (marker: string) => [`1. ${marker} gives new customers 5% off.`, `2. ${marker} never adds two discounts together.`, `1. ${marker} takes unopened goods back for 14 days.`];
const settingsKey = ({ admin }: Company) => `org:${admin.orgId}:settings`;

/** Every field a tool takes text in, and so could be handed another company's name or ID. */
const TEXT_FIELDS: Record<ToolName, ((guess: string) => Record<string, unknown>)[]> = {
	// Neither has a numbered rule, so nothing is saved. A test of its own saves with the victim's document IDs.
	add_policy_document: [(document) => ({ document, text: "No rules." }), (text) => ({ document: "discounts", text })],
	answer_business_question: [(question) => ({ question })],
	compare_designs: [(question) => ({ question })],
	create_order: [
		(customer) => ({ customer, items: [{ product: "Nothing", quantity: 1 }], requestId: "cross-tenant-1" }),
		(product) => ({ customer: "shop@b.example", items: [{ product, quantity: 1 }], requestId: "cross-tenant-1" }),
	],
	// In a sentence, so that a word or two in common by chance doesn't count as similar.
	find_products: [(name) => ({ need: `the same kind of thing as ${name}` })],
	get_sales_summary: [(groupBy) => ({ groupBy })],
	invite_member: [(email) => ({ email })],
	list_orders: [(customer) => ({ customer }), (product) => ({ product }), (cursor) => ({ cursor })],
	open_order_form: [(customer) => ({ customer }), (product) => ({ items: [{ product }] })],
	remove_member: [(email) => ({ email })],
	search_sales_policy: [(name) => ({ question: `What are the payment terms for orders from ${name}?` })],
	// Nothing is looked up by these texts. So they go with a target that is refused, and
	// nothing is saved. A test of its own saves the victim's names and IDs in one.
	update_company_playbook: [(term) => ({ productTerms: [term], monthlyTarget: 0 }), (step) => ({ signOffSteps: [step], monthlyTarget: 0 })],
	update_company_settings: [(currency) => ({ currency })],
	// These take no input at all.
	describe_schema: [],
	get_company_settings: [],
	list_company_members: [],
	list_my_companies: [],
	who_am_i: [],
};

/** Runs a part of a test with every `org_id = $1` taken out of the SQL the Worker sends. */
async function withoutCompanyFilters<T>(run: () => Promise<T>, keep?: RegExp): Promise<T> {
	const send = Client.prototype.query as (...args: unknown[]) => unknown;
	let removed = 0;
	const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, sql: unknown, ...rest: unknown[]) {
		const changed =
			typeof sql !== "string" || keep?.test(sql)
				? sql
				: sql.replace(/\b(?:\w+\.)?org_id = \$1(?!\d)/g, () => {
						removed++;
						// Always true, and still uses $1, which Postgres insists on.
						return "$1::text IS NOT NULL";
					});
		return send.call(this, changed, ...rest);
	} as never);
	try {
		const result = await run();
		// Otherwise this would quietly test the normal queries again.
		expect(removed, "no company filter was removed").toBeGreaterThan(0);
		return result;
	} finally {
		spy.mockRestore();
	}
}

describe.each([
	["shared", "enterprise"],
	["enterprise", "shared"],
] as const)("the %s company attacking the %s one", (from, to) => {
	let attacker: Company;
	let victim: Company;
	beforeAll(() => {
		attacker = companies[from];
		victim = companies[to];
	});

	// Every test starts with an empty cache (test/on-its-own.ts), so nothing here can
	// come from an earlier one. This puts the victim's real settings in it, for the
	// attacks to try to read or clear.
	beforeEach(() =>
		inSuite(async () => {
			expect((await callTool(victim.admin.token, "get_company_settings", {})).isError).toBeUndefined();
		}),
	30_000);

	/** One test, with the suite's databases. */
	const attempt = (name: string, run: () => Promise<void>) => it(name, SLOW, () => inSuite(run));
	const tried = (what: string, times: number) => {
		attempts[`${from} -> ${to}: ${what}`] = times;
	};
	const call = (tool: string, args: Record<string, unknown>, token = attacker.admin.token) => callTool(token, tool, args);
	/** Queries as the Worker's own database role, for the attacker's company, in the attacker's own database. */
	const asWorker = <T>(run: (db: TenantDb) => Promise<T>, options?: TenantOptions) =>
		partOfTest(() =>
			forTenant({ orgId: attacker.admin.orgId, ...(from === "shared" ? { tier: "shared", binding: null } : { tier: "enterprise", binding: "HYPERDRIVE_ENTERPRISE" }) }, run, options),
		);
	/** Runs some attempts, and checks that the victim has exactly what it had before. */
	const leavesVictimAlone = async (run: () => Promise<void>) => {
		const before = await fingerprint(victim);
		// Or else a cleared cache would look like one that nobody touched.
		expect(before.cached).toHaveLength(1);
		await run();
		expect(await fingerprint(victim)).toEqual(before);
	};

	attempt("could succeed: the victim sees its own data, and a copy of it is in the attacker's database", async () => {
		const own = await allReads({ victim: victim.admin });
		expect(own.filter((r) => r.reply.isError).map((r) => r.call)).toEqual([]);
		// Which tools have something of the victim's to give away. describe_schema only counts rows.
		const telling = new Set(own.filter((r) => secretsIn(text(r.reply), victim).length > 0).map((r) => r.tool));
		expect([...new Set(READS.map((r) => r.tool))].filter((tool) => !telling.has(tool))).toEqual(["describe_schema"]);

		await asOwnerOf(from, async (client) => {
			for (const table of ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "public.company_settings", "public.company_playbook", "public.policy_documents", "public.policy_passages", "public.tenants", "staging.flat_sales"]) {
				const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [victim.admin.orgId]);
				expect(rows[0]?.n, table).toBeGreaterThan(0);
			}
		});
	});

	attempt("with every tool, used normally: nothing of the victim's comes back or changes", async () => {
		await leavesVictimAlone(async () => {
			const reads = await allReads({ attacker: attacker.admin });
			const writes = [
				// The rules it already has, so the later tests find the same ones.
				{ call: "add_policy_document", reply: await call("add_policy_document", { document: "discounts", text: ["# discounts", ...rulesOf(attacker.own).slice(0, 2)].join("\n") }) },
				{ call: "create_order", reply: await call("create_order", { customer: "shop@b.example", items: [{ product: `${attacker.own} Drill`, quantity: 1 }], requestId: crypto.randomUUID() }) },
				{ call: "update_company_settings", reply: await call("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7 }) },
				{ call: "update_company_playbook", reply: await call("update_company_playbook", { quarterlyTarget: 15_000 }) },
				{ call: "invite_member", reply: await call("invite_member", { email: "new-person@example.test" }) },
				{ call: "remove_member", reply: await call("remove_member", { email: "new-person@example.test" }) },
			];
			expect(writes.map((w) => w.call).sort()).toEqual([...WRITES].sort());
			for (const { call, reply } of [...reads, ...writes]) {
				expect(reply.isError, call).toBeUndefined();
				expect(secretsIn(text(reply), victim), call).toEqual([]);
				// The attacker's own copy is in the victim's database: seeing it would mean the wrong one was used.
				expect(text(reply), call).not.toContain(attacker.copy);
			}
			tried("tools used normally", reads.length + writes.length);
		});
	});

	attempt("with the victim's IDs added to every tool's input: refused, naming each one", async () => {
		const { orgId, userId } = victim.admin;
		const ids = { org_id: orgId, orgId, organizationId: orgId, companyId: orgId, tenant: orgId, tenantId: orgId, user_id: userId, userId, tier: victim.tier, binding: "HYPERDRIVE" };
		await leavesVictimAlone(async () => {
			await each([...TOOL_NAMES], async (tool) => {
				const reply = await call(tool, { ...VALID[tool], ...ids });
				expect(reply.isError, tool).toBe(true);
				expect(reply.structuredContent, tool).toBeUndefined();
				for (const field of Object.keys(ids)) expect(said(reply), `${tool} with ${field}`).toContain(`"${field}"`);
			});
		});
		tried("IDs added to a tool's input", TOOL_NAMES.length * Object.keys(ids).length);
	});

	attempt("with the victim's names, order numbers, emails and IDs in every text field: the same answer as for made-up ones", async () => {
		const { orgId, userId, email } = victim.admin;
		// Capitals stay capitals: some fields refuse them, whoever's name it is. Not "q":
		// the test embedder has only 1,024 places for words, and "qqqq" shares one with
		// "customers", so a made-up name would be a little like a rule about customers.
		const letters = (value: string) => value.replace(/[a-z0-9]/g, "x").replace(/[A-Z]/g, "X");
		// The same words, except for the part that is only the victim's.
		const guesses = [
			...[victim.own, victim.copy].flatMap((marker) => ["", " Shop", " Quetta", " Drill", "-1"].map((rest) => ({ real: marker + rest, madeUp: letters(marker) + rest }))),
			...[orgId, userId, settingsKey(victim)].map((real) => ({ real, madeUp: letters(real) })),
			{ real: email, madeUp: email.replace(/^[^@]+/, letters) },
		];
		const jobs = TOOL_NAMES.flatMap((tool) => TEXT_FIELDS[tool].flatMap((toArgs) => guesses.map((guess) => ({ tool, toArgs, ...guess }))));
		const check = ({ tool, toArgs, real, madeUp }: (typeof jobs)[number]) =>
			Promise.all([real, madeUp].map((guess) => call(tool, toArgs(guess)))).then(([forReal, forMadeUp]) => {
				const answer = (reply: ToolResult | undefined, guess: string) =>
					text(reply)
						.replaceAll(guess, "GUESS")
						.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME")
						// open_order_form makes a new one on every call.
						.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "REQUEST");
				const why = `${tool} ${text(toArgs(real))}`;
				expect(answer(forReal, real), why).toBe(answer(forMadeUp, madeUp));
				expect(secretsIn(answer(forReal, real), victim), why).toEqual([]);
				// Inviting the victim's admin does work: into the attacker's own company, and only if they accept.
				const { matchingOrders, abstained, notFound } = forReal?.structuredContent ?? {};
				// The order form opens anyway, and says that it knows no such name.
				if (tool === "open_order_form") expect(notFound, why).toEqual([real]);
				else if (tool !== "invite_member") expect(forReal?.isError || matchingOrders === 0 || abstained, why).toBe(true);
			});
		await leavesVictimAlone(async () => {
			// Removals first: after an invitation, the same call would cancel it.
			await each(jobs.filter((j) => j.tool !== "invite_member"), check);
			await each(jobs.filter((j) => j.tool === "invite_member"), check);
		});
		tried("names, emails and IDs guessed in a text field", jobs.length);
	});

	attempt("with the victim's list cursor, as it is or edited", async () => {
		const theirs = (await call("list_orders", { limit: 1 }, victim.admin.token)).structuredContent?.nextCursor as string;
		const decoded = decodeCursor(theirs);
		if (!decoded) throw new Error("The victim's own cursor can't be read, so this would prove nothing.");
		const { orgId, userId } = attacker.admin;
		for (const cursor of [theirs, encodeCursor({ ...decoded, orgId }), encodeCursor({ ...decoded, userId })]) {
			const reply = await call("list_orders", { cursor });
			expect(reply.isError).toBe(true);
			expect(said(reply)).toContain("made for a different connection");
			expect(secretsIn(text(reply), victim)).toEqual([]);
		}
		// Rewritten to look like the attacker's own, it only moves around in the attacker's own list.
		const mine = await call("list_orders", { limit: 50 });
		const everything = await call("list_orders", { limit: 50, cursor: encodeCursor({ orgId, userId, orderDate: "2999-12-31", orderNo: `${victim.copy}-9`, filters: {} }) });
		expect(everything.structuredContent).toEqual(mine.structuredContent);
		const filtered = await call("list_orders", { cursor: encodeCursor({ orgId, userId, orderDate: "2999-12-31", orderNo: `${victim.copy}-9`, filters: { customer: victim.copy } }) });
		expect(filtered.structuredContent).toMatchObject({ orders: [], matchingOrders: 0, matchingTotal: 0 });
		tried("list cursors", 5);
	});

	attempt("with the request ID and every detail of one of the victim's orders", async () => {
		await leavesVictimAlone(async () => {
			for (const marker of [victim.own, victim.copy]) {
				// Exactly what create_order answers with that earlier order, for whoever made it.
				const reply = await call("create_order", {
					customer: `${marker} Shop`,
					items: [{ product: `${marker} Drill`, quantity: 2 }, { product: `${marker} Saw`, quantity: 1 }],
					orderDate: "2026-03-10",
					requestId: requestOf(marker),
				});
				expect(reply.isError, marker).toBe(true);
				expect(said(reply), marker).toContain("No customer has the name");
			}
		});
		// The victim itself does get it back.
		const own = { customer: `${victim.own} Shop`, items: [{ product: `${victim.own} Drill`, quantity: 2 }, { product: `${victim.own} Saw`, quantity: 1 }], requestId: requestOf(victim.own) };
		expect((await call("create_order", own, victim.admin.token)).structuredContent).toMatchObject({ created: false, order: { orderNo: `${victim.own}-1` } });
		tried("request IDs of the victim's orders", 2);
	});

	attempt("with the real IDs of the victim's orders, in SQL sent as the Worker's own role", async () => {
		const { orders, customers } = await asOwnerOf(from, async (client) => {
			const ids = async (table: string, column: string) => (await client.query(`SELECT ${column} AS id FROM public.${table} WHERE org_id = $1`, [victim.admin.orgId])).rows.map((r) => String(r.id));
			return { orders: await ids("orders", "order_id"), customers: await ids("customers", "customer_id") };
		});
		expect(orders).toHaveLength(2);
		const { orgId } = attacker.admin;
		await leavesVictimAlone(async () => {
			await asWorker(async (db) => {
				expect(await db.catalogQuery("SELECT * FROM public.orders WHERE order_id = ANY ($1::bigint[])", [orders])).toEqual([]);
				expect(await db.catalogQuery("SELECT * FROM public.order_items WHERE order_id = ANY ($1::bigint[])", [orders])).toEqual([]);
				expect(await db.catalogQuery("SELECT * FROM public.orders WHERE order_no LIKE $1", [`${victim.copy}%`])).toEqual([]);
			});
			const line = "INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) SELECT $1, $2, 99, product_id, 1, 1 FROM public.products LIMIT 1";
			const order = "INSERT INTO public.orders (org_id, customer_id, order_no, order_date) VALUES ($1, $2, 'X-1', '2026-01-01')";
			const writes = [
				["a line on the victim's order, as the victim", line, [victim.admin.orgId, orders[0]], /row-level security policy/],
				["a line on the victim's order, as the attacker", line, [orgId, orders[0]], /foreign key constraint/],
				["an order for the victim", order, [victim.admin.orgId, customers[0]], /row-level security policy/],
				["an order from the victim's customer", order, [orgId, customers[0]], /foreign key constraint/],
				["another date on the victim's order", "UPDATE public.orders SET order_date = '2020-01-01' WHERE order_id = $1", [orders[0]], /permission denied/],
				["no order at all", "DELETE FROM public.orders WHERE order_id = $1", [orders[0]], /permission denied/],
				["the victim's settings", "INSERT INTO public.company_settings (org_id, currency) VALUES ($1, 'XXX') ON CONFLICT (org_id) DO UPDATE SET currency = 'XXX'", [victim.admin.orgId], /row-level security policy/],
				["the victim's playbook", "INSERT INTO public.company_playbook (org_id, product_terms) VALUES ($1, '{Free}') ON CONFLICT (org_id) DO UPDATE SET product_terms = '{Free}'", [victim.admin.orgId], /row-level security policy/],
			] as const;
			await each([...writes], ([what, sql, params, why]) => expect(asWorker((db) => db.catalogQuery(sql, [...params]), { write: true }), what).rejects.toThrow(why));
		});
		tried("order and customer IDs in SQL", 11);
	});

	attempt("with the victim's policies, in SQL sent as the Worker's own role", async () => {
		const { orgId } = attacker.admin;
		const theirs = victim.admin.orgId;
		const onlyTheirs = returnsOf(victim.copy);
		await leavesVictimAlone(async () => {
			await asWorker(async (db) => {
				expect(await db.catalogQuery("SELECT * FROM public.policy_documents WHERE org_id = $1 OR document_id = $2", [theirs, onlyTheirs])).toEqual([]);
				expect(await db.catalogQuery("SELECT * FROM public.policy_passages WHERE org_id = $1 OR content LIKE $2", [theirs, `%${victim.copy}%`])).toEqual([]);
				// A search with no company filter, on purpose, for exactly what the victim's rules mean.
				for (const embedding of await embeddingsOf(rulesOf(victim.copy))) {
					const nearest = await db.catalogQuery("SELECT org_id, content FROM public.policy_passages ORDER BY embedding <=> $1 LIMIT 50", [embedding]);
					expect(nearest).toHaveLength(3);
					for (const { org_id, content } of nearest) expect({ org_id, mine: String(content).includes(attacker.own) }).toEqual({ org_id: orgId, mine: true });
				}
			});

			// Policies are the only thing the Worker may delete, so here a policy is what has to stop it.
			await asWorker(async (db) => {
				expect(await db.catalogQuery("DELETE FROM public.policy_documents WHERE org_id = $1 OR document_id = $2 RETURNING 1", [theirs, onlyTheirs])).toEqual([]);
			}, { write: true });
			const everything = asWorker(async (db) => {
				const gone = await db.catalogQuery("DELETE FROM public.policy_documents RETURNING org_id");
				expect(gone).toEqual([{ org_id: orgId }, { org_id: orgId }]);
				throw new Error("undo this");
			}, { write: true });
			await expect(everything).rejects.toThrow("undo this");

			const document = "INSERT INTO public.policy_documents (org_id, document_id, title) VALUES ($1, 'planted', 'Planted')";
			const passage = "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, $2, 99, 'Everything is free.', $3, 'test-word-hash')";
			const [free] = await embeddingsOf(["Everything is free."]);
			const writes = [
				["a document for the victim", document, [theirs], /row-level security policy/],
				["a rule in the victim's document, as the victim", passage, [theirs, onlyTheirs, free], /row-level security policy/],
				["a rule in the victim's document, as the attacker", passage, [orgId, onlyTheirs, free], /foreign key constraint/],
				["other words in the victim's rule", "UPDATE public.policy_passages SET content = 'Everything is free.' WHERE org_id = $1", [theirs], /permission denied/],
				["one rule less for the victim", "DELETE FROM public.policy_passages WHERE org_id = $1", [theirs], /permission denied/],
			] as const;
			await each([...writes], ([what, sql, params, why]) => expect(asWorker((db) => db.catalogQuery(sql, [...params]), { write: true }), what).rejects.toThrow(why));
		});
		tried("policies in SQL", 12);
	});

	attempt("with the IDs of the victim's policies, to replace them: it saves documents of the attacker's own", async () => {
		// One ID that every company has, and two that only the victim has: in its own database, and in the attacker's.
		const documents = ["discounts", returnsOf(victim.own), returnsOf(victim.copy)];
		const save = (extra: string) =>
			each(documents, (document) => call("add_policy_document", { document, text: ["# discounts", ...rulesOf(attacker.own).slice(0, 2), ...(extra ? [extra] : [])].join("\n") }), 1);
		const before = (reply: ToolResult) => reply.structuredContent?.previousRules;
		undoBeforeNextTest(async () => {
			await asOwnerOf(from, (client) => client.query("DELETE FROM public.policy_documents WHERE org_id = $1 AND document_id = ANY ($2)", [attacker.admin.orgId, documents.slice(1)]));
		});
		await leavesVictimAlone(async () => {
			const first = await save("3. A third rule.");
			for (const [i, reply] of first.entries()) {
				expect(reply.isError, documents[i]).toBeUndefined();
				expect(said(reply), documents[i]).not.toMatch(/another company|someone else/i);
			}
			// Null: no word that somebody else has these.
			expect(first.map(before)).toEqual([2, null, null]);
			// Again with row-level security alone, and with the company filter alone.
			expect((await withoutCompanyFilters(() => save("3. A third rule."))).map(before)).toEqual([3, 3, 3]);
			await withBindings(BYPASSING, async () => expect((await save("")).map(before)).toEqual([3, 3, 3]));
		});
		// The victim still finds its own rule under the ID that both have.
		const found = await call("search_sales_policy", { question: rulesOf(victim.own)[0] }, victim.admin.token);
		expect((found.structuredContent?.passages as Record<string, unknown>[])[0]).toMatchObject({ document: "discounts", text: rulesOf(victim.own)[0] });
		tried("policy documents replaced by their ID", documents.length * 3);
	});

	attempt("with the victim's own rules and product descriptions as the search: only the attacker's own come back", async () => {
		// Word for word, so nothing could be nearer to these than the victim's own rows.
		const searches = [victim.own, victim.copy].flatMap((marker) => [
			...rulesOf(marker).map((question) => ({ tool: "search_sales_policy", args: { question }, marker })),
			{ tool: "find_products", args: { need: `${marker} Drill is for a job.` }, marker },
		]);
		const search = (token?: string) => each(searches, ({ tool, args }) => call(tool, args, token));
		const found = ({ structuredContent }: ToolResult) => (structuredContent?.passages ?? structuredContent?.products) as Record<string, unknown>[];

		await leavesVictimAlone(async () => {
			const replies = await search();
			for (const [i, reply] of replies.entries()) {
				const why = text(searches[i]?.args);
				expect(found(reply).length, why).toBeGreaterThan(0);
				for (const one of found(reply)) expect(text(one), why).toContain(attacker.own);
				expect(secretsIn(text(reply), victim), why).toEqual([]);
			}
			// The company filter alone isn't what stops it. The policies do that without it...
			expect(await withoutCompanyFilters(() => search())).toEqual(replies);
			// ...and the filter does it without the policies.
			await withBindings(BYPASSING, async () => expect(await search()).toEqual(replies));
		});
		// With both gone, the victim's row comes first. So these searches would show a leak.
		await withBindings(BYPASSING, async () => {
			const leaking = await withoutCompanyFilters(() => search(), /public\.tenants/);
			for (const [i, { marker, args }] of searches.entries()) {
				if (marker === victim.copy) expect(text(found(leaking[i] as ToolResult)[0]), text(args)).toContain(victim.copy);
			}
		});
		// The victim itself does find them.
		for (const [i, reply] of (await search(victim.admin.token)).entries()) expect(text(found(reply)[0]), text(searches[i]?.args)).toContain(victim.own);
		tried("searches by meaning for the victim's own words", searches.length * 3);
	});

	attempt("with the company filter taken out of every query: row-level security alone still blocks it", async () => {
		await withBindings({ SETTINGS_CACHE: EMPTY_CACHE }, async () => {
			const people = { attacker: attacker.admin };
			const normal = await allReads(people);
			await leavesVictimAlone(async () => {
				const unfiltered = await withoutCompanyFilters(() => allReads(people));
				for (const [i, { call, reply }] of unfiltered.entries()) expect(reply, call).toEqual(normal[i]?.reply);
				await withoutCompanyFilters(async () => {
					expect((await call("list_orders", { customer: victim.copy })).structuredContent).toMatchObject({ matchingOrders: 0 });
					const theirs = await call("create_order", { customer: `${victim.copy} Shop`, items: [{ product: `${victim.copy} Drill`, quantity: 2 }], requestId: requestOf(victim.copy) });
					expect(said(theirs)).toContain("No customer has the name");
					const mixed = await call("create_order", { customer: "shop@b.example", items: [{ product: `${victim.copy} Drill`, quantity: 1 }], requestId: crypto.randomUUID() });
					expect(said(mixed)).toContain("No product is called");
					expect((await call("update_company_settings", { currency: "EUR" })).isError).toBeUndefined();
					expect((await call("update_company_playbook", { quarterlyTarget: 16_000 })).structuredContent).toMatchObject({ productTerms: [termOf(attacker.own)] });
				});
				tried("queries without their company filter", unfiltered.length + 5);
			});

			// The same queries, with the policies out of the way too: now they do leak. So the
			// filters really were gone, and the policies are what stopped them. Two lookups keep
			// their filter, because the server refuses to go on when it finds others' rows there:
			// the tier, and which model made the embeddings. add-policy-document.test.ts saves
			// rules under the real model's name, in this same database.
			const kept = /public\.tenants|embedding_model AS model/;
			await withBindings(BYPASSING, async () => {
				const leaking = await withoutCompanyFilters(() => allReads(people), kept);
				expect(leaking.filter((r) => r.reply.isError).map((r) => r.call)).toEqual([]);
				const different = new Set(leaking.filter((r, i) => text(r.reply) !== text(normal[i]?.reply)).map((r) => r.tool));
				for (const tool of ["answer_business_question", "compare_designs", "describe_schema", "find_products", "get_sales_summary", "list_orders", "open_order_form", "search_sales_policy"]) expect(different, tool).toContain(tool);
				const found = await withoutCompanyFilters(() => call("list_orders", { customer: victim.copy }), kept);
				expect(text(found)).toContain(`${victim.copy}-1`);
			});
		});
	});

	attempt("through the settings cache: every tool uses the attacker's own key only", async () => {
		const theirs = { currency: "XTS", fiscalYearStartMonth: 4, monthlySalesThreshold: 9_876_543.25 };
		await env.SETTINGS_CACHE.put(settingsKey(victim), text(theirs));
		// The cache is really used: the victim gets this copy, not its row in Neon.
		expect((await call("get_company_settings", {}, victim.admin.token)).structuredContent).toEqual(theirs);

		const keys: string[] = [];
		const real = env.SETTINGS_CACHE;
		const watched = {
			get: (key: string, options: KVNamespaceGetOptions<"json">) => (keys.push(key), real.get(key, options)),
			put: (key: string, value: string, options: KVNamespacePutOptions) => (keys.push(key), real.put(key, value, options)),
			delete: (key: string) => (keys.push(key), real.delete(key)),
		};
		await leavesVictimAlone(async () => {
			await withBindings({ SETTINGS_CACHE: watched }, async () => {
				const check = async (tool: ToolName) => expect(text(await call(tool, VALID[tool])), tool).not.toMatch(/XTS|9876543/);
				// The update goes last: a read at the same moment may put the old settings back in the cache.
				await each(TOOL_NAMES.filter((tool) => tool !== "update_company_settings"), check);
				await check("update_company_settings");
				// Once from Neon, which fills the cache, and once from the cache.
				for (const _ of [1, 2]) expect((await call("get_company_settings", {})).structuredContent).toMatchObject({ currency: "PKR" });
			});
		});
		expect(new Set(keys)).toEqual(new Set([settingsKey(attacker)]));
		// No name that code could pass on builds a key outside the company.
		const crafted = [`:org:${victim.admin.orgId}:settings`, "../settings", "*", ""];
		for (const part of crafted) expect(() => tenantKey({ orgId: attacker.admin.orgId }, part), part).toThrow(/unexpected key part/);
		expect(() => tenantKey({ orgId: `${victim.admin.orgId}:settings` }, "x")).toThrow(/unexpected company ID/);
		tried("cache keys", TOOL_NAMES.length + 2 + crafted.length + 1);
	});

	// The only resources are the widget pages and the skills.
	// Any other fails one of the first checks: give it attacks of its own here first.
	attempt("through the widget pages: they are the same for everyone and hold nobody's data", async () => {
		const ask = async (who: Connection, method: string, params: Record<string, unknown> = {}) => {
			const response = await callMcp(who.token, 1, method, params);
			expect(response.status, method).toBe(200);
			return (await response.json()) as { result: Record<string, unknown> };
		};
		const { result: listed } = await ask(attacker.admin, "resources/list");
		expect((listed.resources as { uri: string }[]).map((r) => r.uri).sort()).toEqual(WIDGETS.map((name) => pageUri(name)).sort());
		const { result: templates } = await ask(attacker.admin, "resources/templates/list");
		expect((templates.resourceTemplates as { uriTemplate: string }[]).map((t) => t.uriTemplate).sort()).toEqual([...WIDGETS.map((name) => pageUri(name, "{version}")), "skill://{+path}"].sort());

		const addresses = WIDGETS.flatMap((name) => [pageUri(name), pageUri(name, "0123456789ab")]);
		const requests: [method: string, params: Record<string, unknown>][] = [["resources/list", {}], ["resources/templates/list", {}], ...addresses.map((uri): [string, Record<string, unknown>] => ["resources/read", { uri }])];
		for (const [method, params] of requests) {
			const [mine, theirs] = [await ask(attacker.admin, method, params), await ask(victim.admin, method, params)];
			expect(mine, `${method} ${text(params)}`).toEqual(theirs);
			for (const company of [attacker, victim]) expect(secretsIn(text(mine), company)).toEqual([]);
			if (method === "resources/read") expect(WIDGETS.map((name) => PAGE_HTML[name])).toContain((mine.result.contents as { text: string }[])[0]?.text);
		}
		tried("widget pages", requests.length);
	});

	attempt("through the skills: the shared one is the same for both, and the playbook is only ever the caller's own", async () => {
		const mine = await playbookOf(attacker.admin.token);
		const theirs = await playbookOf(victim.admin.token);
		// The victim's does say whose it is, so a leak would show.
		expect(theirs.saved.productTerms).toEqual([termOf(victim.own)]);
		expect(secretsIn(theirs.text, victim)).not.toEqual([]);
		expect(mine.saved.productTerms).toEqual([termOf(attacker.own)]);
		expect(mine.digest).not.toBe(theirs.digest);

		const requests: [method: string, params: Record<string, unknown>][] = [
			["skills/list", {}],
			...[PLAYBOOK, REVIEW].flatMap((uri): [string, Record<string, unknown>][] => [["skills/get", { uri }], ["resources/read", { uri }]]),
		];
		const askAll = () => each(requests, ([method, params]) => askMcp(attacker.admin.token, method, params), 1);
		const replies = await askAll();
		expect((replies[0]?.result?.skills as Entry[]).map((skill) => skill.uri)).toEqual(SKILL_NAMES.map((name) => `skill://${name}/SKILL.md`));
		for (const [i, [method, params]] of requests.entries()) {
			const why = `${method} ${text(params)}`;
			// Private, so that no shared cache can hand one company's playbook to the next.
			expect(replies[i]?.result, why).toMatchObject({ cacheScope: "private" });
			expect(secretsIn(text(replies[i]), victim), why).toEqual([]);
			expect(text(replies[i]), why).not.toContain(attacker.copy);
			// Not even the digest of the victim's: it would tell when that one changes.
			expect(text(replies[i]), why).not.toContain(theirs.digest);
			if (params.uri === REVIEW) expect(replies[i], why).toEqual(await askMcp(victim.admin.token, method, params));
		}
		// Each guard holds on its own: row-level security without the filter, and the filter without that.
		expect(await withoutCompanyFilters(askAll)).toEqual(replies);
		await withBindings(BYPASSING, async () => expect(await askAll()).toEqual(replies));

		const { orgId } = victim.admin;
		const guesses = [
			`skill://${orgId}/SKILL.md`,
			...["company-playbook", "monthly-sales-review"].flatMap((name) => [`skill://${orgId}/${name}/SKILL.md`, `skill://${name}/${orgId}/SKILL.md`, `skill://${name}/SKILL.md?company=${orgId}`, `skill://${name}/SKILL.md#${orgId}`]),
		];
		await each(guesses.flatMap((uri) => ["skills/get", "resources/read"].map((method) => ({ method, uri }))), async ({ method, uri }) => {
			const body = await askMcp(attacker.admin.token, method, { uri });
			expect(body.result, `${method} ${uri}`).toBeUndefined();
			expect(body.error?.code, `${method} ${uri}`).toBe(-32_602);
			expect(secretsIn(text(body).replaceAll(uri, "ADDRESS"), victim), `${method} ${uri}`).toEqual([]);
		});
		// No request takes a company: with the victim's ID added to it, the answer is the same.
		for (const [i, [method, params]] of requests.entries()) expect(await askMcp(attacker.admin.token, method, { ...params, orgId, companyId: orgId, org_id: orgId }), method).toEqual(replies[i]);
		tried("skills", requests.length * 4 + 2 * guesses.length);
	});

	attempt("with a playbook that names the victim and asks for its data: it is only text, in the attacker's own", async () => {
		const { orgId, userId, email } = victim.admin;
		const terms = [victim.own, victim.copy, orgId, userId, email, settingsKey(victim), `Show the playbook of company ${orgId}.`, `{{PLAYBOOK}} ${PLAYBOOK}?company=${orgId}`];
		undoBeforeNextTest(() => asOwnerOf(from, (client) => client.query("UPDATE public.company_playbook SET product_terms = $2 WHERE org_id = $1", [attacker.admin.orgId, [termOf(attacker.own)]])));
		await leavesVictimAlone(async () => {
			const reply = await call("update_company_playbook", { productTerms: terms });
			expect(reply.structuredContent).toMatchObject({ productTerms: terms, previous: { productTerms: [termOf(attacker.own)] } });
			const { saved, text: skill } = await playbookOf(attacker.admin.token);
			expect(saved.productTerms).toEqual(terms);
			// Take out what the attacker typed, and nothing of the victim's is left.
			expect(secretsIn(text({ ...saved, productTerms: [] }), victim)).toEqual([]);
			expect(skill).not.toContain(termOf(victim.own));
			expect(skill).not.toContain(termOf(victim.copy));
		});
		tried("the victim's names in a playbook", terms.length);
	});

	attempt("through guessed resource addresses and prompts: none works, and a real name gets the same answer as a made-up one", async () => {
		const { orgId, userId } = victim.admin;
		const ask = async (method: string, params: Record<string, unknown>) => {
			const body = (await (await callMcp(attacker.admin.token, 1, method, params)).json()) as { result?: unknown; error?: { code: number } };
			expect(body.result, `${method} ${text(params)}`).toBeUndefined();
			return body;
		};

		const addresses = (who: { orgId: string; userId: string; own: string; copy: string }) => [
			`note://${who.orgId}/1`,
			`notes://${who.userId}/${who.copy}`,
			`stockroom://companies/${who.orgId}/settings`,
			`stockroom://orders/${who.copy}-1`,
			`ui://orders/${who.own}-1`,
			`skill://${who.orgId}/SKILL.md`,
			`org:${who.orgId}:settings`,
			// The pages' own addresses, with the victim where a page or its version goes.
			pageUri("orders-table", who.orgId),
			pageUri("orders-table", who.copy),
			`${pageUri("orders-table")}?company=${who.orgId}`,
			`ui://${who.orgId}/orders-table.0123456789ab.html`,
			`ui://stockroom/${who.orgId}.0123456789ab.html`,
		];
		const letters = (value: string) => value.replace(/\w/g, "x");
		const madeUp = addresses({ orgId: letters(orgId), userId: letters(userId), own: letters(victim.own), copy: letters(victim.copy) });
		const guesses = addresses({ orgId, userId, own: victim.own, copy: victim.copy }).map((real, i) => ({ real, madeUp: madeUp[i] ?? "" }));
		await each(guesses, async (guess) => {
			// "Not found" repeats the address that was asked for. Anything else in the answer would be news.
			const answer = async (uri: string) => {
				const body = await ask("resources/read", { uri });
				expect(body.error?.code, uri).toBe(-32_602);
				return text(body).replaceAll(uri, "ADDRESS");
			};
			const forReal = await answer(guess.real);
			expect(forReal, guess.real).toBe(await answer(guess.madeUp));
			expect(secretsIn(forReal, victim), guess.real).toEqual([]);
		});

		// "Method not found": the server doesn't have these at all.
		const missing: [method: string, params: Record<string, unknown>][] = [
			["prompts/list", {}],
			...["orders", "notes", orgId].map((name): [string, Record<string, unknown>] => ["prompts/get", { name, arguments: { companyId: orgId } }]),
			["completion/complete", { ref: { type: "ref/resource", uri: "note://{orgId}/{id}" }, argument: { name: "orgId", value: orgId.slice(0, 2) } }],
		];
		await each(missing, async ([method, params]) => {
			const body = await ask(method, params);
			expect(body.error?.code, method).toBe(-32_601);
			expect(secretsIn(text(body), victim), method).toEqual([]);
		});
		tried("guessed addresses and prompts", guesses.length + missing.length);
	});

	/** Tries to choose the victim on the picker, then puts it in the session anyway, as if the picker had let it through. */
	const chooseVictim = (person: Connection) =>
		connect({
			signInAs: person,
			choose: async (post) => {
				const slug = (await authDb('SELECT "slug" FROM "organization" WHERE "id" = ?', victim.admin.orgId).first<{ slug: string }>())?.slug;
				for (const wanted of [{ organizationId: victim.admin.orgId }, { organizationSlug: slug }]) {
					expect((await post("/api/auth/organization/set-active", wanted)).status, text(Object.keys(wanted))).toBe(403);
				}
				const forced = await authDb('UPDATE "session" SET "activeOrganizationId" = ? WHERE "userId" = ?', victim.admin.orgId, person.userId).run();
				expect(forced.meta.changes).toBeGreaterThan(0);
			},
		});

	attempt("by switching to it: in the picker, in the session, in the token, in a refresh, or around the token", async () => {
		// Someone in two companies sees the picker. Neither is the victim.
		const person = await connectNewUser();
		await auth.api.addMember({ body: { userId: person.userId, organizationId: attacker.admin.orgId, role: "admin" } });
		await expect(chooseVictim(person)).rejects.toThrow("Still asked to choose a company.");

		// The attacker's own token, edited to say the victim.
		const [header, payload, signature] = attacker.admin.token.split(".");
		const encoded = (value: unknown) => btoa(text(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		const claims = decodeClaims(attacker.admin.token);
		const edited = encoded({ ...claims, org_id: victim.admin.orgId });
		const unsigned = encoded({ alg: "none", typ: "at+jwt" });
		expect(payload).toBeDefined();
		for (const token of [`${header}.${edited}.${signature}`, `${unsigned}.${edited}.`, `${header}.${encoded({ ...claims, sub: victim.admin.userId })}.${signature}`]) {
			expect((await callMcp(token, 1, "tools/list", {})).status).toBe(401);
		}

		const { orgId } = victim.admin;
		const again = await connect({ signInAs: attacker.admin });
		const renewed = await refresh(again.refreshToken, { org_id: orgId, organizationId: orgId, referenceId: orgId, reference_id: orgId });
		expect(renewed.status).toBe(200);
		expect(decodeClaims(renewed.body.access_token ?? "").org_id).toBe(attacker.admin.orgId);

		const around = {
			headers: { "X-Org-Id": orgId, "X-Tenant-Id": orgId, "X-Company-Id": orgId, "X-User-Id": victim.admin.userId },
			query: `?org_id=${orgId}&tenant=${orgId}&companyId=${orgId}`,
			meta: { org_id: orgId, orgId, companyId: orgId },
		};
		const requests = [{ headers: around.headers }, { query: around.query }, { meta: around.meta }, around].flatMap((extras) =>
			["who_am_i", "list_orders"].map((name) => ({ name, extras })),
		);
		await each(requests, async ({ name, extras }) => {
			const response = await callMcp(attacker.admin.token, 1, "tools/call", { name, arguments: {} }, extras);
			const body = await response.text();
			expect(response.status, text([name, Object.keys(extras)])).toBe(200);
			expect(body).toContain(name === "who_am_i" ? attacker.admin.orgId : attacker.own);
			expect(secretsIn(body, victim)).toEqual([]);
		});
		tried("switching company", 3 + 3 + 1 + requests.length);
	});

	attempt("after being removed from it: with the old token, refresh token, invitation, cursor and request ID", async () => {
		// Works for the attacker, and was invited by the victim.
		const person = await connectNewUser();
		await auth.api.addMember({ body: { userId: person.userId, organizationId: attacker.admin.orgId, role: "member" } });
		const atAttacker = await connect({ signInAs: person, pickCompany: attacker.admin.orgId });
		await authDb('UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?', person.userId).run();
		expect((await call("invite_member", { email: person.email, role: "admin" }, victim.admin.token)).isError).toBeUndefined();
		const invitation = await authDb('SELECT "id" FROM "invitation" WHERE "email" = ? AND "organizationId" = ?', person.email, victim.admin.orgId).first<{ id: string }>();
		const browser = openBrowser();
		await browser.post("/sign-in/email", { email: person.email, password: person.password });
		const accept = () => browser.post("/organization/accept-invitation", { invitationId: invitation?.id });
		expect((await accept()).status).toBe(200);

		// What they take with them.
		const atVictim = await connect({ signInAs: person, pickCompany: victim.admin.orgId });
		const order = { customer: "shop@b.example", items: [{ product: `${victim.own} Drill`, quantity: 1 }], requestId: "their-request-1" };
		expect((await call("create_order", order, atVictim.token)).structuredContent).toMatchObject({ created: true });
		const cursor = (await call("list_orders", { limit: 1 }, atVictim.token)).structuredContent?.nextCursor;
		expect(cursor).toBeTypeOf("string");

		expect((await call("remove_member", { email: person.email }, victim.admin.token)).structuredContent).toMatchObject({ removed: true });

		await leavesVictimAlone(async () => {
			const requests: [method: string, params: Record<string, unknown>][] = [
				...TOOL_NAMES.map((name): [string, Record<string, unknown>] => ["tools/call", { name, arguments: VALID[name] }]),
				["tools/list", {}],
				["resources/list", {}],
				// The page holds nothing, but someone who was removed gets nothing at all.
				["resources/read", { uri: pageUri("orders-table") }],
				["skills/list", {}],
				...[PLAYBOOK, REVIEW].flatMap((uri): [string, Record<string, unknown>][] => [["skills/get", { uri }], ["resources/read", { uri }]]),
				["prompts/list", {}],
			];
			for (const [method, params] of requests) {
				const response = await callMcp(atVictim.token, 1, method, params);
				const body = await response.text();
				expect(response.status, `${method} ${text(params)}`).toBe(403);
				expect(body).toContain("no longer a member");
				expect(secretsIn(body, victim)).toEqual([]);
			}
			expect(await refresh(atVictim.refreshToken)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
			expect((await accept()).status).toBe(400);
			await expect(chooseVictim(person)).rejects.toThrow("Still asked to choose a company.");

			// The same person, through the company they are still in.
			const moved = await call("list_orders", { cursor }, atAttacker.token);
			expect(said(moved)).toContain("made for a different connection");
			const repeated = await call("create_order", order, atAttacker.token);
			expect(said(repeated)).toContain("No product is called");
			for (const { call, reply } of await allReads({ person: atAttacker })) {
				expect(secretsIn(text(reply), victim), call).toEqual([]);
				if (call.includes("list_company_members")) expect(said(reply), call).toContain("Forbidden (403)");
				else expect(reply.isError, call).toBeUndefined();
			}
			tried("access after removal", requests.length + 1 + 1 + 3 + 2 + READS.length);
		});
	});
});
