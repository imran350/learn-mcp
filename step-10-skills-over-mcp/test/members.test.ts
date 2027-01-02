import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { auth } from "../src/auth/index.ts";
import { DISABLED_COMPANY_ROUTES } from "../src/auth/options.ts";
import { BASE, callMcp, callTool, connect, type Connection, connectNewUser, openBrowser, refresh } from "./helpers.ts";
import { playbookOf } from "./playbooks.ts";

// A company's life: invite, accept, work in it, leave it. Mostly sign-in data, in
// the simulated D1.

const SLOW = { timeout: 60_000 };

const db = (sql: string, ...params: unknown[]) => env.AUTH_DB.prepare(sql).bind(...params);
const count = async (table: string, where: string, ...params: unknown[]) =>
	Number((await db(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`, ...params).first<{ n: number }>())?.n);
/** What `npm run user:verify-email` does. */
const verify = (email: string) => db('UPDATE "user" SET "emailVerified" = 1 WHERE "email" = ?', email).run();
const setRole = (who: Connection, orgId: string, role: string) => db('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?', role, who.userId, orgId).run();
const invitationId = async (email: string) => (await db('SELECT "id" FROM "invitation" WHERE "email" = ? ORDER BY "createdAt" DESC', email).first<{ id: string }>())?.id;

let admin: Connection;
let person: Connection;

beforeEach(async () => {
	admin = await connectNewUser();
	person = await connectNewUser();
}, 60_000);

const invite = (email = person.email, role?: string) => callTool(admin.token, "invite_member", role ? { email, role } : { email });
const remove = (email = person.email) => callTool(admin.token, "remove_member", { email });

async function signIn(who: Connection) {
	const browser = openBrowser();
	expect((await browser.post("/sign-in/email", { email: who.email, password: who.password })).status).toBe(200);
	return browser;
}

/** Invites `person`, accepts in their browser, and connects them to the admin's company. */
async function join(role?: string): Promise<Connection> {
	await verify(person.email);
	expect((await invite(person.email, role)).isError).toBeUndefined();
	const browser = await signIn(person);
	expect((await browser.post("/organization/accept-invitation", { invitationId: await invitationId(person.email) })).status).toBe(200);
	return connect({ signInAs: person, pickCompany: admin.orgId });
}

describe("inviting", () => {
	it("lets a verified person accept on the invitations page, then connect with the invited role", SLOW, async () => {
		await verify(person.email);
		// Another spelling of the same address.
		const invited = await invite(` ${person.email.toUpperCase()} `);
		expect(invited.structuredContent).toMatchObject({ email: person.email, role: "member", acceptAt: `${BASE}/invitations` });
		// The link carries nothing that would let someone else in.
		expect(JSON.stringify(invited)).not.toContain(await invitationId(person.email));

		const browser = await signIn(person);
		const before = await browser.page("/invitations");
		expect(before).toContain("invited you as a member");
		expect(before).toContain('data-action="/organization/accept-invitation"');
		expect((await browser.post("/organization/accept-invitation", { invitationId: await invitationId(person.email) })).status).toBe(200);
		expect(await browser.page("/invitations")).toContain("No invitations are waiting for you");

		const member = await connect({ signInAs: person, pickCompany: admin.orgId });
		expect((await callTool(member.token, "who_am_i", {})).structuredContent).toMatchObject({ companyId: admin.orgId, role: "member" });
	});

	it("can give the admin role, and a second invitation replaces the first", SLOW, async () => {
		await invite(person.email, "member");
		await invite(person.email, "admin");
		expect(await count("invitation", '"email" = ?', person.email)).toBe(1);
		const member = await join("admin");
		expect((await callTool(member.token, "who_am_i", {})).structuredContent).toMatchObject({ role: "admin" });
	});

	it("says no for someone already in the company, and nothing about who has an account", SLOW, async () => {
		await join();
		expect((await invite()).content[0]?.text).toContain("already in this company");
		const stranger = await connectNewUser();
		const [known, unknown] = [await invite(stranger.email), await invite("no-account@example.test")];
		const shape = (r: typeof known, email: string) => JSON.stringify(r).replaceAll(email, "EMAIL").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME");
		expect(shape(known, stranger.email)).toBe(shape(unknown, "no-account@example.test"));
	});
});

describe("an invitation is refused", () => {
	const accept = async (browser: ReturnType<typeof openBrowser>, email = person.email) =>
		browser.post("/organization/accept-invitation", { invitationId: await invitationId(email) });
	const isMember = (who = person) => count("member", '"userId" = ? AND "organizationId" = ?', who.userId, admin.orgId);

	it("to someone whose email isn't verified, on the page and on Better Auth's own route", SLOW, async () => {
		await invite();
		const browser = await signIn(person);
		const page = await browser.page("/invitations");
		expect(page).toContain("isn't verified");
		// The page doesn't even say that there is one.
		expect(page).not.toMatch(/invited you|accept-invitation/);
		for (const route of ["accept", "reject"]) {
			const refused = await browser.post(`/organization/${route}-invitation`, { invitationId: await invitationId(person.email) });
			expect(refused.status, route).toBe(403);
			expect(refused.text, route).toMatch(/verif/i);
		}
		expect(await isMember()).toBe(0);
	});

	it("to anyone else, even verified and holding its ID", SLOW, async () => {
		await invite();
		const other = await connectNewUser();
		await verify(other.email);
		const browser = await signIn(other);
		expect(await browser.page("/invitations")).toContain("No invitations are waiting for you");
		expect((await accept(browser)).status).toBe(403);
		expect(await isMember(other)).toBe(0);
	});

	it("without a session, or from another site's page", SLOW, async () => {
		await invite();
		await verify(person.email);
		expect((await accept(openBrowser())).status).toBe(401);
		const browser = await signIn(person);
		const forged = await browser.post("/organization/accept-invitation", { invitationId: await invitationId(person.email) }, "https://evil.example");
		expect(forged.status).toBe(403);
		expect(await isMember()).toBe(0);
	});

	it("once it has expired, been used, declined or cancelled", SLOW, async () => {
		await verify(person.email);
		const browser = await signIn(person);

		await invite();
		await db('UPDATE "invitation" SET "expiresAt" = ? WHERE "email" = ?', "2026-01-01T00:00:00.000Z", person.email).run();
		expect(await browser.page("/invitations")).toContain("No invitations are waiting for you");
		expect((await accept(browser)).status).toBe(400);

		// Inviting again renews it.
		await invite();
		expect((await browser.post("/organization/reject-invitation", { invitationId: await invitationId(person.email) })).status).toBe(200);
		expect((await accept(browser)).status).toBe(400);

		await invite();
		expect((await remove()).structuredContent).toMatchObject({ removed: false, invitationCancelled: true });
		expect((await accept(browser)).status).toBe(400);
		expect(await isMember()).toBe(0);

		await invite();
		expect((await accept(browser)).status).toBe(200);
		expect((await accept(browser)).status).toBe(400);
		expect(await isMember()).toBe(1);
	});

	it("when the admin who sent it is no longer an admin", SLOW, async () => {
		await verify(person.email);
		await invite();
		const browser = await signIn(person);
		await setRole(admin, admin.orgId, "member");
		const demoted = await accept(browser);
		expect(demoted.status).toBe(403);
		expect(demoted.text).toContain("no longer an admin");
		await db('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?', admin.userId, admin.orgId).run();
		expect((await accept(browser)).status).toBe(403);
		expect(await isMember()).toBe(0);
	});
});

describe("removing", () => {
	it("ends access on the next call and leaves no way back, but touches no other company", SLOW, async () => {
		const own = await connect({ signInAs: person });
		const member = await join();
		expect((await callTool(member.token, "who_am_i", {})).isError).toBeUndefined();
		const inCompany = ['"userId" = ? AND "referenceId" = ?', person.userId, admin.orgId] as const;
		expect(await count("oauthRefreshToken", ...inCompany)).toBeGreaterThan(0);
		expect(await count("oauthConsent", ...inCompany)).toBe(1);

		expect((await remove()).structuredContent).toEqual({ email: person.email, removed: true, invitationCancelled: false });

		const next = await callMcp(member.token, 1, "tools/call", { name: "who_am_i", arguments: {} });
		expect(next.status).toBe(403);
		expect(await next.text()).toContain("no longer a member");
		for (const table of ["oauthRefreshToken", "oauthAccessToken", "oauthConsent"]) expect(await count(table, ...inCompany), table).toBe(0);
		expect(await refresh(member.refreshToken)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });

		// The same app's connection to their own company still works, and still
		// refreshes after the removed one's token was tried.
		expect((await callTool(own.token, "who_am_i", {})).structuredContent).toMatchObject({ companyId: person.orgId });
		const renewed = await refresh(own.refreshToken);
		expect(renewed.status).toBe(200);
		expect((await callTool(renewed.body.access_token ?? "", "who_am_i", {})).isError).toBeUndefined();
		// Connecting again only leads to their own company.
		const again = await connect({ signInAs: person });
		expect([again.pickerHtml, again.orgId]).toEqual([undefined, person.orgId]);

		// Asked again, there is nobody to remove.
		expect((await remove()).content[0]?.text).toContain("Nobody in this company has the email");
	});

	it("makes no new token for someone removed half-way through a refresh", SLOW, async () => {
		const member = await join();
		// Only the membership goes, as if remove_member had stopped right there.
		await db('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?', person.userId, admin.orgId).run();
		expect(await refresh(member.refreshToken)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
		// Calling it again finishes the job.
		await remove();
		expect(await count("oauthRefreshToken", '"userId" = ? AND "referenceId" = ?', person.userId, admin.orgId)).toBe(0);
	});

	it("doesn't work on yourself, or on someone in another company only", SLOW, async () => {
		expect((await remove(admin.email)).content[0]?.text).toContain("can't remove yourself");
		expect((await callTool(admin.token, "who_am_i", {})).isError).toBeUndefined();

		const [theirs, nobodys] = [await remove(person.email), await remove("no-account@example.test")];
		expect(JSON.stringify(theirs).replaceAll(person.email, "EMAIL")).toBe(JSON.stringify(nobodys).replaceAll("no-account@example.test", "EMAIL"));
		expect((await callTool(person.token, "who_am_i", {})).structuredContent).toMatchObject({ companyId: person.orgId, role: "admin" });
	});

	it("lets someone removed from the company they started connect again, to a new one", SLOW, async () => {
		const coAdmin = await join("admin");
		expect((await callTool(coAdmin.token, "remove_member", { email: admin.email })).structuredContent).toMatchObject({ removed: true });
		const again = await connect({ signInAs: admin });
		expect(again.orgId).not.toBe(admin.orgId);
		expect((await callTool(again.token, "who_am_i", {})).structuredContent).toMatchObject({ role: "admin" });
	});
});

describe("a member who isn't an admin", () => {
	it("gets a 403-style error from every admin tool, and nothing changes", SLOW, async () => {
		const member = await join();
		const third = await connectNewUser();
		await callTool(admin.token, "update_company_playbook", { monthlyTarget: 100, signOffSteps: ["The owner signs."] });
		const before = await playbookOf(admin.token);
		for (const [tool, args] of [
			["invite_member", { email: third.email }],
			["remove_member", { email: admin.email }],
			["update_company_settings", { currency: "PKR" }],
			["update_company_playbook", { monthlyTarget: 1, signOffSteps: [] }],
			["list_company_members", {}],
			["add_policy_document", { document: "discounts", text: "# Discounts\n\n1. Everything is free.\n" }],
		] as const) {
			const refused = await callTool(member.token, tool, args);
			expect(refused.isError, tool).toBe(true);
			expect(refused.structuredContent, tool).toBeUndefined();
			expect(refused.content[0]?.text, tool).toContain("Forbidden (403): only company admins can");
		}
		expect(await count("invitation", '"email" = ?', third.email)).toBe(0);
		expect(await count("member", '"organizationId" = ?', admin.orgId)).toBe(2);
		// Reading them is for everyone. The playbook is the admin's, unchanged.
		expect(await playbookOf(member.token)).toEqual(before);
		expect(before.saved).toMatchObject({ monthlyTarget: 100, signOffSteps: ["The owner signs."] });
		expect((await callTool(member.token, "get_company_settings", {})).structuredContent).toMatchObject({ currency: null });
		expect((await callTool(member.token, "search_sales_policy", { question: "Everything is free." })).structuredContent).toMatchObject({ abstained: true });
	});

	it("includes an admin demoted a moment ago", SLOW, async () => {
		const coAdmin = await join("admin");
		await setRole(person, admin.orgId, "member");
		expect((await callTool(coAdmin.token, "remove_member", { email: admin.email })).content[0]?.text).toContain("Forbidden (403)");
		expect((await callTool(coAdmin.token, "update_company_playbook", { monthlyTarget: 1 })).content[0]?.text).toContain("Forbidden (403)");
		expect((await callTool(admin.token, "who_am_i", {})).isError).toBeUndefined();
	});
});

describe("list_my_companies", () => {
	it("lists the user's own companies, marks the current one, and says to reconnect", SLOW, async () => {
		const member = await join();
		const listed = async (who: Connection) => (await callTool(who.token, "list_my_companies", {})).structuredContent as { companies: { role: string; current: boolean }[]; howToSwitch: string };
		const inTheirs = await listed(member);
		expect(inTheirs.companies.map(({ role, current }) => ({ role, current }))).toEqual([
			{ role: "member", current: true },
			{ role: "admin", current: false },
		]);
		expect(inTheirs.howToSwitch).toContain("connect it again");
		expect((await listed(person)).companies.map(({ role, current }) => ({ role, current }))).toEqual([
			{ role: "admin", current: true },
			{ role: "member", current: false },
		]);
		// The admin isn't told about the other person's own company, and nobody gets an ID to try.
		expect((await listed(admin)).companies).toHaveLength(1);
		for (const id of [admin.orgId, person.orgId]) expect(JSON.stringify(inTheirs)).not.toContain(id);
	});
});

describe("Better Auth's own company routes", () => {
	const OPEN = ["/organization/accept-invitation", "/organization/reject-invitation", "/organization/set-active"];

	it("are all either switched off or used by our pages", () => {
		const routes = Object.values(auth.api).flatMap((endpoint) => {
			const { path } = endpoint as { path?: string };
			return path?.startsWith("/organization/") ? [path] : [];
		});
		expect([...new Set(routes)].sort()).toEqual([...DISABLED_COMPANY_ROUTES, ...OPEN].sort());
	});

	it("can't be used to go around the tools, even by an admin", SLOW, async () => {
		const browser = await signIn(admin);
		for (const route of DISABLED_COMPANY_ROUTES) {
			expect((await browser.post(route, { organizationId: admin.orgId, email: person.email, role: "owner" })).status, route).toBe(404);
		}
		for (const odd of ["/organization/leave/", "//organization/leave", "/organization/%6Ceave"]) {
			expect((await browser.post(odd, { organizationId: admin.orgId })).status, odd).toBe(404);
		}
		expect(await count("member", '"organizationId" = ?', admin.orgId)).toBe(1);
	});

	it("can't leave one person with two memberships of a company", async () => {
		const again = db('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)', crypto.randomUUID(), admin.orgId, admin.userId, "member", "2026-01-01");
		await expect(again.run()).rejects.toThrow(/UNIQUE/);
	});
});

describe("the invitations page", () => {
	it("asks a visitor to sign in, and shows names as text, never as HTML", SLOW, async () => {
		const visitor = await (await exports.default.fetch(`${BASE}/invitations`)).text();
		expect(visitor).toContain('data-action="/sign-in/email"');

		await db('UPDATE "organization" SET "name" = ? WHERE "id" = ?', "<img src=x onerror=alert(1)>", admin.orgId).run();
		await db('UPDATE "user" SET "name" = ? WHERE "id" = ?', "<b>Boss</b>", admin.userId).run();
		await verify(person.email);
		await invite();
		const html = await (await signIn(person)).page("/invitations");
		expect(html).toContain("&lt;img src=x");
		expect(html).toContain("&lt;b&gt;Boss");
		expect(html).not.toMatch(/<img|<b>/);
	});
});
