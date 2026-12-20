import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, callMcp, callTool, connectNewUser, decodeClaims } from "./helpers.ts";

// Checks that /mcp is protected the way MCP's authorization spec asks, and that
// tools see the right user, company and current role. Everything runs against
// the simulated D1 and KV inside the Workers runtime.

const SLOW = { timeout: 20_000 };

type WhoAmI = { userId: string; email: string; companyId: string; companyName: string; role: string };

describe("the /mcp door", () => {
	it("answers 401 with discovery info when there is no token", SLOW, async () => {
		const response = await callMcp(undefined, 1, "tools/list", {});
		expect(response.status).toBe(401);

		// The header tells the client where to find out how to sign in.
		const challenge = response.headers.get("WWW-Authenticate") ?? "";
		expect(challenge).toMatch(/^Bearer /);
		const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
		expect(metadataUrl).toBe(`${BASE}/.well-known/oauth-protected-resource/mcp`);

		// Following it leads to our auth server, which advertises CIMD.
		const metadata = (await (await exports.default.fetch(metadataUrl ?? "")).json()) as {
			resource: string;
			authorization_servers: string[];
		};
		expect(metadata.resource).toBe(`${BASE}/mcp`);
		const [issuer] = metadata.authorization_servers;
		const issuerPath = new URL(issuer ?? "").pathname;
		const asMetadata = (await (
			await exports.default.fetch(`${BASE}/.well-known/oauth-authorization-server${issuerPath}`)
		).json()) as { issuer: string; client_id_metadata_document_supported?: boolean };
		expect(asMetadata.issuer).toBe(issuer);
		expect(asMetadata.client_id_metadata_document_supported).toBe(true);
	});

	it("answers 401 for a token that isn't ours", async () => {
		const response = await callMcp("not-a-real-token", 1, "tools/list", {});
		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
	});

	it("answers 401 for a token whose claims were edited", SLOW, async () => {
		const { token } = await connectNewUser();
		// Swap in another company's ID without re-signing: the signature breaks.
		const [header, , signature] = token.split(".");
		const claims = { ...decodeClaims(token), org_id: "someone-elses-company" };
		const payload = btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		const response = await callMcp(`${header}.${payload}.${signature}`, 1, "tools/list", {});
		expect(response.status).toBe(401);
	});

	it("answers 403 insufficient_scope for a token without the notes scope", SLOW, async () => {
		const { token } = await connectNewUser("openid profile");
		const response = await callMcp(token, 1, "tools/list", {});
		expect(response.status).toBe(403);
		const challenge = response.headers.get("WWW-Authenticate") ?? "";
		expect(challenge).toContain("insufficient_scope");
		expect(challenge).toContain("notes");
	});
});

describe("identity inside tools", () => {
	it("gives tools the user, their company from the token, and their role", SLOW, async () => {
		const me = await connectNewUser();
		const claims = decodeClaims(me.token);
		expect(claims.org_id).toBe(me.orgId);

		const result = await callTool(me.token, "who_am_i", {});
		expect(result.isError).toBeUndefined();
		const who = result.structuredContent as WhoAmI;
		expect(who.userId).toBe(me.userId);
		expect(who.email).toBe(me.email);
		expect(who.companyId).toBe(me.orgId);
		expect(who.companyName).toMatch(/'s company$/);
		// A new account's personal company makes them its admin.
		expect(who.role).toBe("admin");
	});

	it("sees a demotion on the very next call, with the same token", SLOW, async () => {
		const me = await connectNewUser();
		expect(((await callTool(me.token, "who_am_i", {})).structuredContent as WhoAmI).role).toBe("admin");

		await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?')
			.bind("member", me.userId, me.orgId)
			.run();

		// The token didn't change; the role is read from D1 on every request.
		expect(((await callTool(me.token, "who_am_i", {})).structuredContent as WhoAmI).role).toBe("member");
	});

	it("refuses a user removed from the company, even with a valid token", SLOW, async () => {
		const me = await connectNewUser();
		await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
			.bind(me.userId, me.orgId)
			.run();

		const response = await callMcp(me.token, 1, "tools/list", {});
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: { message: string } };
		expect(body.error.message).toContain("no longer a member");
	});

	it("takes no company or user ID from the model", SLOW, async () => {
		const { token } = await connectNewUser();
		const listed = (await (await callMcp(token, 1, "tools/list", {})).json()) as {
			result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] };
		};
		for (const tool of listed.result.tools) {
			const fields = Object.keys(tool.inputSchema.properties ?? {});
			expect(fields.filter((f) => /org|company|user|tenant/i.test(f))).toEqual([]);
		}
	});
});
