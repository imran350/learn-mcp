import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { SKILL_NAMES } from "../../src/call-log.ts";
import { createServer } from "../../src/server.ts";
import { registerSkills } from "../../src/skills/register.ts";
import { type ServedSkill, SHARED_SKILLS } from "../../src/skills/source.ts";
import { logOf } from "../logs.ts";
import { asking, type Reply, tenant, toolCtx } from "./ask.ts";

// How an app gets a skill from the real server: the list, one entry, one file.
// What the skill says is in skills.test.ts. That no company reaches another one
// this way is in test/tenancy/cross-tenant.test.ts.

const ask = asking(() => createServer({ ctx: tenant, ran: [] }));

const REVIEW = "skill://monthly-sales-review/SKILL.md";
/** Kept by the user's own app and no shared cache, for a minute. */
const PRIVATE = { ttlMs: 60_000, cacheScope: "private" };

interface Entry {
	uri: string;
	frontmatter: { name: string };
	resources: { uri: string; digest: string; size: number }[];
}
const listed = async () => (await ask("skills/list")).result?.skills as Entry[];

async function digestOf(text: string): Promise<string> {
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
	return `sha256:${[...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

describe("the skills an app is offered", () => {
	it("are announced by the server", async () => {
		const { result } = await ask("server/discover");
		expect(result?.capabilities).toMatchObject({ extensions: { "io.modelcontextprotocol/skills": {} } });
	});

	it("are the shared ones, for a member as well as an admin", async () => {
		const asAdmin = asking(() => createServer({ ctx: { ...tenant, role: "admin" }, ran: [] }));
		const { result } = await ask("skills/list");
		expect((result?.skills as Entry[]).map((skill) => skill.frontmatter.name)).toEqual([...SKILL_NAMES]);
		expect(await asAdmin("skills/list")).toEqual({ jsonrpc: "2.0", id: 1, result });
	});

	it("have the same entry in the list and on its own", async () => {
		for (const skill of await listed()) expect((await ask("skills/get", { uri: skill.uri })).result).toMatchObject({ skill });
	});

	it("come with exactly the bytes that their digest promises, which is what the user approves", async () => {
		const files = (await listed()).flatMap((skill) => skill.resources);
		expect(files.map((file) => file.uri)).toEqual([REVIEW]);
		for (const { uri, digest, size } of files) {
			const { result } = await ask("resources/read", { uri });
			const [file] = result?.contents as { uri: string; mimeType: string; text: string }[];
			expect(file).toMatchObject({ uri, mimeType: "text/markdown" });
			expect({ digest: await digestOf(file?.text ?? ""), size: new TextEncoder().encode(file?.text).length }).toEqual({ digest, size });
		}
	});

	it("are never kept by a shared cache", async () => {
		for (const reply of [await ask("skills/list"), await ask("skills/get", { uri: REVIEW }), await ask("resources/read", { uri: REVIEW })]) expect(reply.result).toMatchObject(PRIVATE);
	});
});

describe("a skill that isn't there", () => {
	it.each([
		"skill://company-playbook/SKILL.md",
		"skill://org-unit/SKILL.md",
		"skill://monthly-sales-review/",
		"skill://monthly-sales-review/OTHER.md",
		"skill://monthly-sales-review/constructor",
		"skill://monthly-sales-review/__proto__",
		"skill://monthly-sales-review/SKILL.md?company=org-unit",
		"skill://monthly-sales-review-2/SKILL.md",
		"skill://MONTHLY-SALES-REVIEW/SKILL.md",
	])("%s is not found, and the log doesn't repeat the address", async (uri) => {
		for (const method of ["skills/get", "resources/read"]) {
			let reply: Reply = {};
			const { skillLines, raw } = await logOf(async () => {
				reply = await ask(method, { uri });
			});
			expect(reply.result, method).toBeUndefined();
			expect(reply.error?.code, method).toBe(-32_602);
			expect(skillLines, method).toEqual([expect.objectContaining({ method, outcome: "refused", code: "not_found" })]);
			expect(raw, method).not.toContain(uri);
		}
	});
});

describe("when a skill can't be loaded", () => {
	// What Postgres really says: a table, a column and somebody's row.
	const fromPostgres = Object.assign(new Error('duplicate key value violates unique constraint "company_playbook_pkey": Key (org_id)=(org-secret) exists'), { code: "23505", detail: "Al-Noor Traders" });
	const broken = (files: ServedSkill["files"]): ServedSkill => ({ name: "monthly-sales-review", files });
	const askWith = (...skills: ServedSkill[]) =>
		asking(() => {
			const server = new McpServer({ name: "unit", version: "0" });
			registerSkills(server, toolCtx, skills);
			return server;
		});
	const requests: [method: string, params: Record<string, unknown>][] = [
		["skills/list", {}],
		["skills/get", { uri: REVIEW }],
		["resources/read", { uri: REVIEW }],
	];

	it.each(requests)("%s says so, and the database's own words reach neither the app nor the log", async (method, params) => {
		const ask = askWith(broken(async () => Promise.reject(fromPostgres)));
		let reply: Reply = {};
		const { skillLines, raw } = await logOf(async () => {
			reply = await ask(method, params);
		});
		expect(reply.error).toEqual({ code: -32_603, message: "The server could not load its skills just now. Nothing was changed. Try again in a moment." });
		expect(skillLines).toEqual([expect.objectContaining({ method, outcome: "failed", code: "23505" })]);
		expect(JSON.stringify(reply) + raw).not.toMatch(/duplicate|company_playbook|org-secret|Al-Noor/);
	});

	it("treats a skill with a broken header the same way, without quoting it", async () => {
		const ask = askWith(broken(async () => ({ "SKILL.md": "---\nname: [Al-Noor Traders\n---\n" })));
		let replies: Reply[] = [];
		const { skillLines, raw } = await logOf(async () => {
			replies = [await ask("skills/list"), await ask("skills/get", { uri: REVIEW })];
		});
		for (const reply of replies) expect(reply.error?.message).toContain("could not load its skills");
		expect(skillLines.map((line) => line.outcome)).toEqual(["failed", "failed"]);
		expect(JSON.stringify(replies) + raw).not.toContain("Al-Noor");
	});
});

describe("the log line for a skill request", () => {
	it("names the company, user, app, method and skill, once per request", async () => {
		const { skillLines, lines, raw } = await logOf(async () => {
			await ask("skills/list");
			await ask("skills/get", { uri: REVIEW });
			await ask("resources/read", { uri: REVIEW });
		});
		const who = { company: "org:org-unit", user: "user-unit", app: "unit", requestId: "unit-1", outcome: "ok", ms: expect.any(Number) };
		expect(skillLines).toEqual([
			{ ...who, method: "skills/list", skill: undefined },
			{ ...who, method: "skills/get", skill: "monthly-sales-review" },
			{ ...who, method: "resources/read", skill: "monthly-sales-review" },
		]);
		expect(lines).toEqual([]);
		expect(raw).not.toContain("Settle the month");
	});

	it("has a name for every skill there is", () => {
		expect(SHARED_SKILLS.map((skill) => skill.name)).toEqual([...SKILL_NAMES]);
	});
});
