import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// Shared helpers for tests that run inside the Workers runtime and call the
// real Worker from src/index.ts. They sign in the way Claude does, through
// Better Auth's own OAuth routes, so every test uses a genuine token.

/** The local origin (cloudflare.config.ts uses it in "test" mode). */
export const BASE = "http://localhost:5173";
export const PROTOCOL_VERSION = "2026-07-28";
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

function call(path: string, init?: RequestInit): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, { redirect: "manual", ...init });
}

/** A tiny cookie jar: keeps the session cookie between sign-up and consent. */
class CookieJar {
	private readonly cookies = new Map<string, string>();
	store(response: Response): void {
		for (const line of response.headers.getSetCookie()) {
			const [pair] = line.split(";");
			const eq = pair?.indexOf("=") ?? -1;
			if (pair && eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
		}
	}
	header(): string {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	}
}

/** The signed part of a page URL's query, as the sign-in pages post it back. */
function signedQuery(url: string): string {
	const params = new URL(url, BASE).searchParams;
	const names = new Set(params.getAll("ba_param"));
	const signed = new URLSearchParams();
	for (const [key, value] of params) if (key === "sig" || key === "ba_param" || names.has(key)) signed.append(key, value);
	return signed.toString();
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	const toB64Url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	const verifier = toB64Url(bytes);
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
	return { verifier, challenge: toB64Url(digest) };
}

let clientId: string | undefined;

/** One OAuth client per test file, registered through DCR like an older client. */
async function testClient(): Promise<string> {
	if (clientId) return clientId;
	const response = await call("/api/auth/oauth2/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			client_name: "Vitest client",
			redirect_uris: [REDIRECT_URI],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		}),
	});
	expect(response.status).toBeLessThan(300);
	clientId = ((await response.json()) as { client_id: string }).client_id;
	return clientId;
}

export interface Connection {
	token: string;
	userId: string;
	orgId: string;
	email: string;
}

let userCounter = 0;

/**
 * Creates a new user (and so a new personal company) and connects them,
 * exactly as Claude would: authorize, sign up on /sign-in, allow on /consent,
 * then swap the code for a token.
 */
export async function connectNewUser(scope = "openid profile offline_access notes"): Promise<Connection> {
	const client = await testClient();
	const { verifier, challenge } = await pkce();
	const jar = new CookieJar();
	// Each test user signs in from their own address, like separate people do.
	// Better Auth rate-limits per CF-Connecting-IP, so sharing one address would
	// trip the sign-in and consent limits after a few users (which is the point
	// of the limits).
	const ip = `203.0.113.${(userCounter % 250) + 1}`;
	const json = (body: unknown) => ({
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
			Origin: BASE,
			Cookie: jar.header(),
			"CF-Connecting-IP": ip,
		},
		body: JSON.stringify(body),
	});

	const authorizeQuery = new URLSearchParams({
		response_type: "code",
		client_id: client,
		redirect_uri: REDIRECT_URI,
		scope,
		state: "test-state",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: `${BASE}/mcp`,
	});
	// A browser navigation, so Better Auth answers with a redirect to /sign-in.
	const authorize = await call(`/api/auth/oauth2/authorize?${authorizeQuery}`, {
		headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate" },
	});
	jar.store(authorize);
	const signInUrl = authorize.headers.get("Location") ?? "";
	expect(new URL(signInUrl, BASE).pathname).toBe("/sign-in");

	const email = `user-${Date.now()}-${userCounter++}@example.test`;
	const signUp = await call(
		"/api/auth/sign-up/email",
		json({ name: `Test User ${userCounter}`, email, password: "correct-horse-battery", oauth_query: signedQuery(signInUrl) }),
	);
	jar.store(signUp);
	expect(signUp.status).toBe(200);
	const consentUrl = ((await signUp.json()) as { url: string }).url;
	expect(new URL(consentUrl, BASE).pathname).toBe("/consent");

	const consent = await call("/api/auth/oauth2/consent", json({ accept: true, oauth_query: signedQuery(consentUrl) }));
	expect(consent.status).toBe(200);
	const callback = new URL(((await consent.json()) as { url: string }).url);
	const code = callback.searchParams.get("code") ?? "";

	const tokenResponse = await call("/api/auth/oauth2/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT_URI,
			client_id: client,
			code_verifier: verifier,
			resource: `${BASE}/mcp`,
		}),
	});
	expect(tokenResponse.status).toBe(200);
	const token = ((await tokenResponse.json()) as { access_token: string }).access_token;
	const claims = decodeClaims(token);
	return { token, userId: String(claims.sub), orgId: String(claims.org_id), email };
}

/** Reads a JWT's payload without verifying it (the server does that). */
export function decodeClaims(token: string): Record<string, unknown> {
	const payload = token.split(".")[1] ?? "";
	return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
}

/** Sends one stateless MCP request to /mcp, the way a 2026-07-28 client does. */
export function callMcp(
	token: string | undefined,
	id: number,
	method: string,
	params: Record<string, unknown>,
): Promise<Response> {
	const headers: Record<string, string> = {
		// Real clients always send Host. The handler checks it (to block DNS
		// rebinding attacks on a local server) and answers 403 when it's missing.
		Host: "localhost:5173",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		// The spec repeats the method (and tool name) in headers so gateways can
		// route without reading the body; the server checks they match the body.
		"Mcp-Method": method,
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	// Mcp-Name mirrors params.name (tools/call, prompts/get) or params.uri
	// (resources/read); the server rejects the request with 400 if it's missing.
	if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
	else if (typeof params.uri === "string") headers["Mcp-Name"] = params.uri;

	return call("/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				// No handshake: every request carries its version and capabilities.
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
				},
			},
		}),
	});
}

export type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};

let nextId = 1000;

/** Calls one tool as `token`'s user and returns its result, failing on a non-200. */
export async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const response = await callMcp(token, nextId++, "tools/call", { name, arguments: args });
	expect(response.status).toBe(200);
	const body = (await response.json()) as { result?: ToolResult; error?: { message: string } };
	// A schema rejection comes back as a tool error result, not a JSON-RPC error.
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}
