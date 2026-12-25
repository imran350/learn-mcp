import { env, exports, withEnv } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { auth } from "../src/auth/index.ts";
import { TOOL_NAMES, type ToolName } from "../src/call-log.ts";
import { parseTenantContext, type TenantContext } from "../src/tenant/context.ts";
import { tenantEnvelope, tenantEnvelopeSchema, tenantKey, tenantName, tenantObjectName } from "../src/tenant/names.ts";
import { threeCompanies } from "./companies.ts";
import { BASE, callingDirectly, callMcp, callTool, connect, type Connection, connectNewUser, decodeClaims } from "./helpers.ts";

// One tenant context per request: the names built from it, the ways people try
// to get around it, and the one log line each call leaves.

const SLOW = { timeout: 60_000 };

const CTX: TenantContext = { orgId: "org-a", userId: "user-1", role: "member", tier: "shared", clientId: "app", requestId: "req-1" };

/** Input each tool accepts, so that a refusal can only be about what a test adds to it. */
const VALID: Record<ToolName, Record<string, unknown>> = {
	answer_business_question: { question: "best_customers" },
	compare_designs: { question: "revenue_by_city" },
	create_order: { customer: "Nobody Trading", items: [{ product: "Nothing", quantity: 1 }], requestId: "tenant-context-1" },
	describe_schema: {},
	get_sales_summary: { groupBy: "month" },
	list_company_members: {},
	list_orders: {},
	who_am_i: {},
};

const addMember = (person: Connection, company: Connection) =>
	auth.api.addMember({ body: { userId: person.userId, organizationId: company.orgId, role: "member" } });
const setRole = (person: Connection, role: string) =>
	env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind(role, person.userId, person.orgId).run();
const removeMember = (person: Connection) =>
	env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(person.userId, person.orgId).run();

describe("tenant names", () => {
	it("start every key with the company", () => {
		expect(tenantName(CTX)).toBe("org:org-a");
		expect(tenantKey(CTX, "settings")).toBe("org:org-a:settings");
		expect(tenantKey(CTX, "report", "2026-12")).toBe("org:org-a:report:2026-12");
		expect(tenantObjectName(CTX)).toBe("org:org-a:user:user-1");
	});

	it("differ between companies, and between users of one company", () => {
		const names = [CTX, { ...CTX, orgId: "org-b" }, { ...CTX, userId: "user-2" }].map(tenantObjectName);
		expect(new Set(names).size).toBe(3);
		expect(tenantKey(CTX, "settings")).not.toBe(tenantKey({ orgId: "org-b" }, "settings"));
	});

	it("refuse any part that could reach into another company's names", () => {
		for (const bad of ["", ":", "a:b", "org-b:settings", "a b", "a/b", "é", "a\n", "x".repeat(129)]) {
			expect(() => tenantKey({ orgId: bad }, "settings"), `company ${bad}`).toThrow(/unexpected company ID/);
			expect(() => tenantKey(CTX, bad), `part ${bad}`).toThrow(/unexpected key part/);
			expect(() => tenantObjectName({ orgId: "org-a", userId: bad }), `user ${bad}`).toThrow(/unexpected user ID/);
		}
		expect(() => tenantKey(CTX, ...([] as unknown as [string]))).toThrow(/at least one part/);
	});
});

describe("the tenant envelope", () => {
	it("carries the company, user and request, and leaves out what must be looked up again", () => {
		expect(tenantEnvelope(CTX)).toEqual({ orgId: "org-a", userId: "user-1", requestId: "req-1" });
	});

	it("is refused when a part is missing, malformed or extra", () => {
		const good = tenantEnvelope(CTX);
		expect(tenantEnvelopeSchema.safeParse(JSON.parse(JSON.stringify(good))).success).toBe(true);
		for (const bad of [{ ...good, orgId: undefined }, { ...good, userId: "" }, { ...good, orgId: "a:b" }, { ...good, role: "admin" }]) {
			expect(tenantEnvelopeSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
		}
	});
});

describe("the tenant context", () => {
	it("can't be changed, or built half-way", () => {
		const ctx = parseTenantContext(CTX);
		expect(() => Object.assign(ctx, { orgId: "org-b" })).toThrow(TypeError);
		for (const bad of [undefined, {}, { ...CTX, orgId: "" }, { ...CTX, role: "owner" }, { ...CTX, tier: "gold" }]) {
			expect(() => parseTenantContext(bad), JSON.stringify(bad)).toThrow();
		}
	});
});

describe("a call can't get around the tenant context", () => {
	it("with a removed member's token: every tool refuses the next call", SLOW, async () => {
		const [company, person] = [await connectNewUser(), await connectNewUser()];
		await addMember(person, company);
		const member = await connect({ signInAs: person, pickCompany: company.orgId });
		expect((await callTool(member.token, "who_am_i", {})).structuredContent).toMatchObject({ companyId: company.orgId, role: "member" });

		await removeMember(member);

		// The token itself is still good, so only the membership check can refuse it.
		expect(Number(decodeClaims(member.token).exp) * 1000).toBeGreaterThan(Date.now());
		for (const name of TOOL_NAMES) {
			const response = await callMcp(member.token, 1, "tools/call", { name, arguments: VALID[name] });
			expect(response.status, name).toBe(403);
			const body = (await response.json()) as { result?: unknown; error: { message: string } };
			expect(body.result, name).toBeUndefined();
			expect(body.error.message, name).toContain("no longer a member");
		}
		// The admin, and the person's own company, are unaffected.
		expect((await callTool(company.token, "who_am_i", {})).isError).toBeUndefined();
		expect((await callTool(person.token, "who_am_i", {})).structuredContent).toMatchObject({ companyId: person.orgId });
	});

	it("with a demoted admin's token: the admin tool refuses, and the rest still work", SLOW, async () => {
		const admin = await connectNewUser();
		expect((await callTool(admin.token, "list_company_members", {})).isError).toBeUndefined();

		await setRole(admin, "member");

		const refused = await callTool(admin.token, "list_company_members", {});
		expect(refused.isError).toBe(true);
		expect(refused.structuredContent).toBeUndefined();
		expect(refused.content[0]?.text).toContain("Forbidden (403)");
		expect(refused.content[0]?.text).not.toContain(admin.email);
		expect((await callTool(admin.token, "who_am_i", {})).structuredContent).toMatchObject({ role: "member" });

		// A role this server doesn't know gives no access at all.
		await setRole(admin, "auditor");
		expect((await callMcp(admin.token, 1, "tools/list", {})).status).toBe(403);
	});

	it("with an argument that names another company or user: every tool refuses it", SLOW, async () => {
		const [me, other] = [await connectNewUser(), await connectNewUser()];
		const fields = { org_id: other.orgId, orgId: other.orgId, companyId: other.orgId, tenant: other.orgId, user_id: other.userId, userId: other.userId, role: "admin" };
		for (const name of TOOL_NAMES) {
			for (const [field, value] of Object.entries(fields)) {
				const result = await callTool(me.token, name, { ...VALID[name], [field]: value });
				expect(result.isError, `${name} with ${field}`).toBe(true);
				expect(result.structuredContent, `${name} with ${field}`).toBeUndefined();
				// Refused because of that field, not something else in the input.
				expect(result.content[0]?.text, `${name} with ${field}`).toContain(field);
			}
		}
	});

	it("because no tool has such an input, at any depth", SLOW, async () => {
		const { token } = await connectNewUser();
		const listed = (await (await callMcp(token, 1, "tools/list", {})).json()) as { result: { tools: { name: string; inputSchema: Record<string, unknown> }[] } };
		expect(listed.result.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES]);

		const inputNames = (schema: unknown): string[] => {
			if (typeof schema !== "object" || schema === null) return [];
			const { properties } = schema as { properties?: Record<string, unknown> };
			return [...Object.keys(properties ?? {}), ...Object.values(schema).flatMap(inputNames)];
		};
		for (const tool of listed.result.tools) {
			expect(inputNames(tool.inputSchema).filter((name) => /org|company|tenant|user|role|tier/i.test(name)), tool.name).toEqual([]);
			expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
		}
	});
});

describe("the log line for a tool call", () => {
	let b: Connection;
	beforeAll(async () => {
		({ b } = await threeCompanies());
	}, 90_000);
	afterEach(() => vi.restoreAllMocks());

	type Line = { company: string; user: string; app: string; requestId: string; tool?: string; outcome: string; code?: string; ms?: number };

	/** Runs `run` and returns every line it logged, as data and as raw text. */
	async function logOf(run: () => Promise<unknown>): Promise<{ lines: Line[]; raw: string }> {
		const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
		await run();
		const calls = spies.flatMap((spy) => spy.mock.calls);
		vi.restoreAllMocks();
		return { lines: calls.filter(([message]) => message === "Tool call").map(([, line]) => line as Line), raw: JSON.stringify(calls) };
	}

	it("names the company, user, app, tool and outcome, once per call, for every tool", SLOW, async () => {
		for (const tool of TOOL_NAMES) {
			let reply = "";
			const { lines, raw } = await logOf(async () => {
				reply = JSON.stringify(await callTool(b.token, tool, VALID[tool]));
			});
			expect(lines, tool).toEqual([
				{
					company: `org:${b.orgId}`,
					user: b.userId,
					app: expect.stringMatching(/./),
					requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
					tool,
					// The customer it names doesn't exist, so create_order says no.
					outcome: tool === "create_order" ? "refused" : "ok",
					ms: expect.any(Number),
				},
			]);
			// Nothing that was asked or answered: no names, no email, no token.
			for (const secret of ["B-only", "Nobody Trading", b.email, b.token]) expect(raw, tool).not.toContain(secret);
			if (tool === "list_orders") expect(reply).toContain("B-only");
		}
	});

	it("records input that was refused before the tool ran, without repeating it", SLOW, async () => {
		const { lines, raw } = await logOf(async () => {
			await callTool(b.token, "list_orders", { orgId: "someone-elses-company" });
			await callTool(b.token, "get_sales_summary", { groupBy: "Al-Noor Traders" });
			await callMcp(b.token, 1, "tools/call", { name: "Al-Noor-Traders", arguments: {} });
		});
		expect(lines.map(({ company, tool, outcome, code }) => ({ company, tool, outcome, code }))).toEqual([
			{ company: `org:${b.orgId}`, tool: "list_orders", outcome: "refused", code: "invalid_input" },
			{ company: `org:${b.orgId}`, tool: "get_sales_summary", outcome: "refused", code: "invalid_input" },
			{ company: `org:${b.orgId}`, tool: "unknown", outcome: "refused", code: "unknown_tool" },
		]);
		expect(raw).not.toMatch(/someone-elses|Al-Noor/);
	});

	it("records a member refused an admin tool, and a person who was removed", SLOW, async () => {
		const person = await connectNewUser();
		await addMember(person, b);
		const member = await connect({ signInAs: person, pickCompany: b.orgId });
		const { lines } = await logOf(async () => {
			await callTool(member.token, "list_company_members", {});
			await removeMember(member);
			await callMcp(member.token, 1, "tools/call", { name: "list_orders", arguments: {} });
			await callMcp(member.token, 1, "tools/list", {});
		});
		expect(lines.map(({ company, user, tool, outcome, code }) => ({ company, user, tool, outcome, code }))).toEqual([
			{ company: `org:${b.orgId}`, user: person.userId, tool: "list_company_members", outcome: "refused", code: undefined },
			{ company: `org:${b.orgId}`, user: person.userId, tool: "list_orders", outcome: "refused", code: "not_a_member" },
			{ company: `org:${b.orgId}`, user: person.userId, tool: undefined, outcome: "refused", code: "not_a_member" },
		]);
	});

	it("records a failure by its code only", SLOW, async () => {
		const HYPERDRIVE = {
			get connectionString(): string {
				throw new Error("password=hunter2 for Al-Noor Traders");
			},
		};
		let reply = "";
		const { lines, raw } = await logOf(() =>
			withEnv({ ...env, HYPERDRIVE }, () =>
				callingDirectly(async () => {
					reply = JSON.stringify(await callTool(b.token, "list_orders", {}));
				}),
			) as Promise<void>,
		);
		expect(lines).toMatchObject([{ company: `org:${b.orgId}`, tool: "list_orders", outcome: "failed", code: "Error" }]);
		expect(raw + reply).not.toMatch(/hunter2|Al-Noor/);
		expect(reply).toContain("could not reach the database");
	});

	it("is written once for an older client too, whose reply is streamed", SLOW, async () => {
		const older = (name: string, args: Record<string, unknown>) =>
			exports.default.fetch(`${BASE}/mcp`, {
				method: "POST",
				headers: {
					Host: "localhost:5173",
					Authorization: `Bearer ${b.token}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
					"MCP-Protocol-Version": "2025-06-18",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
			});
		const { lines } = await logOf(async () => {
			const good = await older("who_am_i", {});
			expect(good.headers.get("Content-Type")).toContain("text/event-stream");
			expect(await good.text()).toContain(b.orgId);
			await (await older("who_am_i", { orgId: "someone-elses-company" })).text();
		});
		expect(lines.map(({ tool, outcome, code }) => ({ tool, outcome, code }))).toEqual([
			{ tool: "who_am_i", outcome: "ok", code: undefined },
			{ tool: "who_am_i", outcome: "refused", code: "invalid_input" },
		]);
	});
});
