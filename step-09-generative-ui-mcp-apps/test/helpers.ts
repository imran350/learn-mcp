import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import worker from "../src/index.ts";
import { partOfTest } from "./on-its-own.ts";

// Shared helpers for tests that run inside the Workers runtime and call the
// real Worker from src/index.ts. They sign in the way Claude does, through
// Better Auth's own OAuth routes, so every test uses a genuine token.

/** The local origin (cloudflare.config.ts uses it in "test" mode). */
export const BASE = "http://localhost:5173";
export const PROTOCOL_VERSION = "2026-07-28";
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

let direct = false;

function call(path: string, init?: RequestInit<IncomingRequestCfProperties>): Promise<Response> {
	const request = new Request(`${BASE}${path}`, { redirect: "manual", ...init });
	return partOfTest(() => Promise.resolve(direct ? worker.fetch(request, env, createExecutionContext()) : exports.default.fetch(request)));
}

/**
 * Makes every request inside `run` a plain call to the Worker's fetch handler.
 * A request through `exports` starts afresh with the Worker's own bindings; a
 * plain call sees the ones withEnv() swapped in (test/query-check.test.ts).
 */
export async function callingDirectly<T>(run: () => Promise<T>): Promise<T> {
	direct = true;
	try {
		return await run();
	} finally {
		direct = false;
	}
}

/** Stands in for the settings cache and never holds anything, so every read reaches the database. */
export const EMPTY_CACHE = { get: async () => null, put: async () => {}, delete: async () => {} };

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
	/** The test password, so a later connect() can sign the same user in again. */
	password: string;
	/** The HTML of /select-company, when the picker was shown. */
	pickerHtml?: string;
	/** False when consent for this app and company was already given. */
	consentShown: boolean;
	/** The HTML of /consent, when it was shown. */
	consentHtml?: string;
	/** The OpenID Connect ID token issued beside the access token, if any. */
	idToken?: string;
	/** What Claude keeps to get a new access token later, if any. */
	refreshToken?: string;
}

export interface ConnectOptions {
	scope?: string;
	/** Sign in as this existing user instead of creating a new account. */
	signInAs?: { email: string; password: string };
	/** The company to choose if /select-company appears. */
	pickCompany?: string;
	/** What to do on /select-company instead, for a test that tries to choose a company it shouldn't. */
	choose?: (post: Post) => Promise<void>;
}

/** Posts JSON to the server from the signed-in browser. */
type Post = (path: string, body: unknown) => Promise<Response>;

const TEST_PASSWORD = "correct-horse-battery";
let userCounter = 0;

/**
 * An address for one connection or browser, like separate people have. Better
 * Auth rate-limits each route per CF-Connecting-IP, so sharing one address, or
 * sending none, would trip the limits after a few users (which is the point of
 * the limits).
 */
const newAddress = () => ({ "CF-Connecting-IP": `203.0.113.${(userCounter++ % 250) + 1}` });

/**
 * Connects a user exactly as Claude would: authorize, sign up or sign in on
 * /sign-in, pick a company on /select-company if asked, allow on /consent,
 * then swap the code for a token. Without signInAs it creates a new user (and
 * so a new personal company).
 */
export async function connect(options: ConnectOptions = {}): Promise<Connection> {
	const scope = options.scope ?? "openid profile offline_access sales";
	const client = await testClient();
	const { verifier, challenge } = await pkce();
	const jar = new CookieJar();
	const address = newAddress();
	const post: Post = async (path, body) => {
		const response = await call(path, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
				Origin: BASE,
				Cookie: jar.header(),
				...address,
			},
			body: JSON.stringify(body),
		});
		jar.store(response);
		return response;
	};
	/** Posts, and returns the next URL Better Auth sends us to. */
	const step = async (path: string, body: unknown): Promise<string> => {
		const response = await post(path, body);
		expect(response.status, `${path} failed`).toBe(200);
		return ((await response.json()) as { url: string }).url;
	};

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
		headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate", ...address },
	});
	jar.store(authorize);
	const signInUrl = authorize.headers.get("Location") ?? "";
	expect(new URL(signInUrl, BASE).pathname).toBe("/sign-in");

	const email = options.signInAs?.email ?? `user-${Date.now()}-${userCounter}@example.test`;
	const password = options.signInAs?.password ?? TEST_PASSWORD;
	let next = options.signInAs
		? await step("/api/auth/sign-in/email", { email, password, oauth_query: signedQuery(signInUrl) })
		: await step("/api/auth/sign-up/email", {
				name: `Test User ${userCounter}`,
				email,
				password,
				oauth_query: signedQuery(signInUrl),
			});

	let pickerHtml: string | undefined;
	if (new URL(next, BASE).pathname === "/select-company") {
		// The same two calls the picker page's script makes.
		const page = await call(next, { headers: { Cookie: jar.header() } });
		expect(page.status).toBe(200);
		pickerHtml = await page.text();
		if (options.choose) await options.choose(post);
		else {
			expect(options.pickCompany, "the picker appeared but no company was chosen").toBeTypeOf("string");
			expect((await post("/api/auth/organization/set-active", { organizationId: options.pickCompany })).status).toBe(200);
		}
		next = await step("/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(next) });
		if (new URL(next, BASE).pathname === "/select-company") throw new Error("Still asked to choose a company.");
	}
	// Consent is remembered per app, user and company: a repeat connection to
	// the same company goes straight back to the app with a code.
	const consentShown = new URL(next, BASE).pathname === "/consent";
	let consentHtml: string | undefined;
	if (consentShown) {
		const page = await call(next, { headers: { Cookie: jar.header() } });
		expect(page.status).toBe(200);
		consentHtml = await page.text();
	}
	const callback = consentShown
		? new URL(await step("/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(next) }))
		: new URL(next, BASE);
	expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT_URI);
	const code = callback.searchParams.get("code") ?? "";

	const tokenResponse = await call("/api/auth/oauth2/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded", ...address },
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
	const tokens = (await tokenResponse.json()) as { access_token: string; id_token?: string; refresh_token?: string };
	const token = tokens.access_token;
	const claims = decodeClaims(token);
	return {
		token,
		userId: String(claims.sub),
		orgId: String(claims.org_id),
		email,
		password,
		pickerHtml,
		consentShown,
		consentHtml,
		idToken: tokens.id_token,
		refreshToken: tokens.refresh_token,
	};
}

/** Swaps a refresh token for new tokens, as Claude does when the access token runs out. `extra` adds form fields. */
export async function refresh(refreshToken: string | undefined, extra: Record<string, string> = {}): Promise<{ status: number; body: Record<string, string> }> {
	const response = await call("/api/auth/oauth2/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded", ...newAddress() },
		body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken ?? "", client_id: await testClient(), resource: `${BASE}/mcp`, ...extra }),
	});
	return { status: response.status, body: await response.json() };
}

/** A person's browser on our own pages, with no app connecting. It keeps their session cookie. */
export function openBrowser() {
	const jar = new CookieJar();
	const address = newAddress();
	return {
		page: async (path: string): Promise<string> => (await call(path, { headers: { Cookie: jar.header() } })).text(),
		post: async (route: string, body: unknown, origin = BASE): Promise<{ status: number; text: string }> => {
			const response = await call(`/api/auth${route}`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json", Origin: origin, Cookie: jar.header(), ...address },
				body: JSON.stringify(body),
			});
			jar.store(response);
			return { status: response.status, text: await response.text() };
		},
	};
}

/** A brand-new user in their own personal company, connected with these scopes. */
export function connectNewUser(scope?: string): Promise<Connection> {
	return connect({ scope });
}

/** Reads a JWT's payload without verifying it (the server does that). */
export function decodeClaims(token: string): Record<string, unknown> {
	const payload = token.split(".")[1] ?? "";
	return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
}

/** Things a caller can add to a request, for a test that tries to pass the server a company that way. */
export interface Extras {
	headers?: Record<string, string>;
	/** Added to the URL, such as "?org_id=...". */
	query?: string;
	meta?: Record<string, unknown>;
}

/** Sends one stateless MCP request to /mcp, the way a 2026-07-28 client does. */
export function callMcp(
	token: string | undefined,
	id: number,
	method: string,
	params: Record<string, unknown>,
	extras: Extras = {},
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

	return call(`/mcp${extras.query ?? ""}`, {
		method: "POST",
		headers: { ...extras.headers, ...headers },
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
					...extras.meta,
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
