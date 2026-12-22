import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { isAccessToken } from "../src/auth/caller.ts";
import { BASE, callMcp, connectNewUser, PROTOCOL_VERSION } from "./helpers.ts";

// Fixes from the step 04 security review: token type, signed page requests,
// an honest consent page, and cross-site browser calls. Local runtime only.

const SLOW = { timeout: 20_000 };

function page(path: string): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`);
}

describe("token type", () => {
	it("recognises only at+jwt as an access token", () => {
		const jwt = (header: object) => `${btoa(JSON.stringify(header)).replace(/=+$/, "")}.e30.sig`;
		expect(isAccessToken(jwt({ alg: "EdDSA", typ: "at+jwt" }))).toBe(true);
		expect(isAccessToken(jwt({ alg: "EdDSA", typ: "JWT" }))).toBe(false);
		expect(isAccessToken(jwt({ alg: "EdDSA" }))).toBe(false);
		expect(isAccessToken("not-a-jwt")).toBe(false);
	});

	it("refuses our own signed ID token on /mcp", SLOW, async () => {
		const { idToken } = await connectNewUser();
		expect(idToken).toBeTypeOf("string");
		const response = await callMcp(idToken, 1, "tools/list", {});
		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
	});
});

describe("pages only render a request Better Auth signed", () => {
	it("never sends an unknown client to the sign-in page", SLOW, async () => {
		const authorize = await exports.default.fetch(
			`${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
				response_type: "code",
				client_id: "unknown-client",
				redirect_uri: "https://claude.ai/api/mcp/auth_callback",
				scope: "notes",
				code_challenge: "x".repeat(43),
				code_challenge_method: "S256",
			})}`,
			{ redirect: "manual", headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate" } },
		);
		// An unknown client never gets a sign-in page at all.
		expect(new URL(authorize.headers.get("Location") ?? BASE, BASE).pathname).not.toBe("/sign-in");
	});

	it("refuses a forged or edited request on /sign-in and /consent", async () => {
		const forged = new URLSearchParams({
			client_id: "evil",
			scope: "notes",
			redirect_uri: "https://evil.example/cb",
			exp: String(Math.floor(Date.now() / 1000) + 600),
			ba_param: "client_id",
			sig: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
		});
		forged.append("ba_param", "exp");
		forged.append("ba_param", "redirect_uri");
		forged.append("ba_param", "scope");
		for (const path of ["/sign-in", "/consent", "/select-company"]) {
			const html = await (await page(`${path}?${forged}`)).text();
			expect(html).toContain("Start from your AI app");
			expect(html).not.toContain("evil");
		}
	});
});

describe("the consent page says who the app really is", () => {
	it("marks a self-registered (DCR) app as unverified and shows where it sends you", SLOW, async () => {
		const { consentHtml } = await connectNewUser();
		expect(consentHtml).toContain("Unverified app");
		expect(consentHtml).toContain("sent back to <strong>claude.ai</strong>");
		expect(consentHtml).not.toContain("Verified: this app's details");
	});
});

describe("cross-site browser calls", () => {
	it("refuses a call from another site's page, even with a valid token", SLOW, async () => {
		const { token } = await connectNewUser();
		const response = await exports.default.fetch(`${BASE}/mcp`, {
			method: "POST",
			headers: {
				Host: "localhost:5173",
				Origin: "https://evil.example",
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": PROTOCOL_VERSION,
				"Mcp-Method": "tools/list",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/list",
				params: {
					_meta: {
						"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
						"io.modelcontextprotocol/clientCapabilities": {},
						"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
					},
				},
			}),
		});
		expect(response.status).toBe(403);
	});
});
