import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { auth } from "../src/auth/index.ts";
import { callTool, connect, connectNewUser, type ToolResult } from "./helpers.ts";

// Each user sees only their own notes, inside the company their token is for,
// and only admins can list a company's members. Simulated KV and D1 only.

const SLOW = { timeout: 30_000 };

type Note = { id: string; title: string; body: string };
type Members = { members: { name: string; email: string; role: string }[] };

async function createNote(token: string, title: string): Promise<Note> {
	const result = await callTool(token, "create_note", { title, body: `${title} body` });
	expect(result.isError).toBeUndefined();
	return result.structuredContent as Note;
}

function text(result: ToolResult): string {
	return result.content[0]?.text ?? "";
}

describe("notes are per user", () => {
	it("one user can't list, read or delete another user's note", SLOW, async () => {
		const alice = await connectNewUser();
		const bob = await connectNewUser();
		const note = await createNote(alice.token, "Alice's private note");

		// Bob's list never shows it.
		const bobList = (await callTool(bob.token, "list_notes", {})).structuredContent as { notes: Note[] };
		expect(bobList.notes.map((n) => n.id)).not.toContain(note.id);

		// Knowing the exact ID doesn't help: it names a key Bob's store never builds.
		const bobRead = await callTool(bob.token, "get_note", { id: note.id });
		expect(bobRead.isError).toBe(true);
		expect(bobRead.structuredContent).toBeUndefined();
		expect(text(bobRead)).not.toContain("Alice's private note");

		// Bob's delete is a no-op for Alice's note.
		await callTool(bob.token, "delete_note", { id: note.id });
		const aliceRead = await callTool(alice.token, "get_note", { id: note.id });
		expect((aliceRead.structuredContent as Note).title).toBe("Alice's private note");
	});

	it("stores every note under org:<orgId>:user:<userId>:note:<noteId>", SLOW, async () => {
		const me = await connectNewUser();
		const note = await createNote(me.token, "Where am I stored?");
		const key = `org:${me.orgId}:user:${me.userId}:note:${note.id}`;
		expect(await env.NOTES.get(key)).not.toBeNull();
		// Nothing is left under the old, unscoped key layout.
		expect(await env.NOTES.get(`note:${note.id}`)).toBeNull();
	});

	it("keeps a user's notes apart between their two companies", SLOW, async () => {
		const owner = await connectNewUser();
		const other = await connectNewUser();
		await auth.api.addMember({ body: { userId: owner.userId, organizationId: other.orgId, role: "member" } });

		const inOwn = await createNote(owner.token, "Note in my own company");
		const second = await connect({
			signInAs: { email: owner.email, password: owner.password },
			pickCompany: other.orgId,
		});
		const list = (await callTool(second.token, "list_notes", {})).structuredContent as { notes: Note[] };
		expect(list.notes.map((n) => n.id)).not.toContain(inOwn.id);
	});
});

describe("list_company_members is admin-only", () => {
	it("refuses a member with a clear 403-style error", SLOW, async () => {
		const admin = await connectNewUser();
		const member = await connectNewUser();
		await auth.api.addMember({ body: { userId: member.userId, organizationId: admin.orgId, role: "member" } });
		const asMember = await connect({
			signInAs: { email: member.email, password: member.password },
			pickCompany: admin.orgId,
		});

		const refused = await callTool(asMember.token, "list_company_members", {});
		expect(refused.isError).toBe(true);
		expect(text(refused)).toContain("403");
		expect(text(refused)).toContain("only company admins");
		expect(refused.structuredContent).toBeUndefined();
	});

	it("lists the admin's own company, admins first", SLOW, async () => {
		const admin = await connectNewUser();
		const member = await connectNewUser();
		await auth.api.addMember({ body: { userId: member.userId, organizationId: admin.orgId, role: "member" } });

		const result = await callTool(admin.token, "list_company_members", {});
		expect(result.isError).toBeUndefined();
		const { members } = result.structuredContent as Members;
		expect(members.map((m) => [m.email, m.role])).toEqual([
			[admin.email, "admin"],
			[member.email, "member"],
		]);
	});

	it("refuses an admin demoted after connecting, on their next call", SLOW, async () => {
		const admin = await connectNewUser();
		expect((await callTool(admin.token, "list_company_members", {})).isError).toBeUndefined();

		await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?')
			.bind("member", admin.userId, admin.orgId)
			.run();

		expect((await callTool(admin.token, "list_company_members", {})).isError).toBe(true);
	});
});

describe("the /select-company picker", () => {
	it("asks a user in two companies which one, and the token follows the choice", SLOW, async () => {
		const me = await connectNewUser();
		const other = await connectNewUser();
		await auth.api.addMember({ body: { userId: me.userId, organizationId: other.orgId, role: "member" } });

		const chosen = await connect({
			signInAs: { email: me.email, password: me.password },
			pickCompany: other.orgId,
		});

		// The picker was shown, offering both companies with the user's role in each.
		expect(chosen.pickerHtml).toBeDefined();
		expect(chosen.pickerHtml).toContain(`value="${me.orgId}"`);
		expect(chosen.pickerHtml).toContain(`value="${other.orgId}"`);
		expect(chosen.pickerHtml).toContain("(admin)");
		expect(chosen.pickerHtml).toContain("(member)");

		// The token is for the chosen company, and tools see the role there.
		expect(chosen.orgId).toBe(other.orgId);
		const who = (await callTool(chosen.token, "who_am_i", {})).structuredContent as { companyId: string; role: string };
		expect(who).toMatchObject({ companyId: other.orgId, role: "member" });
	});

	it("skips the picker for a user in only one company", SLOW, async () => {
		const me = await connectNewUser();
		const again = await connect({ signInAs: { email: me.email, password: me.password } });
		expect(again.pickerHtml).toBeUndefined();
		expect(again.orgId).toBe(me.orgId);
		// Same app, same company: the earlier consent is remembered.
		expect(again.consentShown).toBe(false);
	});

	it("asks for consent again when the user connects for a different company", SLOW, async () => {
		const me = await connectNewUser();
		const other = await connectNewUser();
		await auth.api.addMember({ body: { userId: me.userId, organizationId: other.orgId, role: "member" } });
		const second = await connect({ signInAs: { email: me.email, password: me.password }, pickCompany: other.orgId });
		expect(second.consentShown).toBe(true);
	});
});
