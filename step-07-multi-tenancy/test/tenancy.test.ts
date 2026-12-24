import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { auth } from "../src/auth/index.ts";
import { callTool, connect, connectNewUser, type ToolResult } from "./helpers.ts";

// Each token is for one company, chosen when the user connects,
// and only admins can list a company's members. Simulated D1 only.

const SLOW = { timeout: 30_000 };

type Members = { members: { name: string; email: string; role: string }[] };

function text(result: ToolResult): string {
	return result.content[0]?.text ?? "";
}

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
