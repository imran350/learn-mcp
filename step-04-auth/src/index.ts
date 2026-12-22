import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import {
	callerFromAuthInfo,
	isAccessToken,
	notAnAccessTokenResponse,
	rejectionResponse,
	resolveCaller,
	toAuthInfo,
} from "./auth/caller.ts";
import { auth, MCP_RESOURCE } from "./auth/index.ts";
import { AUTH_BASE_PATH, CONSENT_PAGE, MCP_PATH, NOTES_SCOPE, SELECT_COMPANY_PAGE, SIGN_IN_PAGE } from "./auth/options.ts";
import { renderConsent, renderSelectCompany, renderSignIn } from "./pages.ts";
import { createServer } from "./server.ts";

// The one path MCP clients call. Shared with the auth config, so the token's
// audience and the route below can't disagree.
const MCP_ROUTE = MCP_PATH;

// The handler is created once, when the isolate starts. It holds only
// configuration and the factory, never request data, so sharing it is safe.
// It calls the factory for every request it answers on /mcp, and the factory
// reads that request's caller from the verified auth info passed below.
//
// The handler also owns the change feed that subscriptions/listen streams read.
// Each server it builds gets a callback that publishes "the resource list
// changed" on that feed. The callback refers to mcpHandler lazily, only when a
// note is created or deleted, by which time mcpHandler is set.
//
// The feed is an in-memory bus inside this isolate, so a notice reaches only
// listen streams held open by this same isolate. See NOTES.md for why that is
// enough for this step.
const mcpHandler = createMcpHandler(
	({ authInfo }) => createServer(() => mcpHandler.notify.resourcesChanged(), callerFromAuthInfo(authInfo)),
	{ route: MCP_ROUTE },
);

/** The raw access token, for the SDK's AuthInfo (requireMcpAuth already checked it). */
function bearerToken(request: Request): string {
	const header = request.headers.get("Authorization") ?? "";
	return header.replace(/^(Bearer|DPoP)\s+/i, "");
}

// Every /mcp request (except CORS preflight) goes through requireMcpAuth first.
// It checks the token's signature against our JWKS, its issuer, its audience
// (it must be made for MCP_RESOURCE, not another server), its expiry and that
// it carries the notes scope. With no token, or a bad one, it answers 401 with
// a WWW-Authenticate header pointing at /.well-known/oauth-protected-resource/mcp,
// which is how Claude and ChatGPT discover where to sign the user in. A token
// without the notes scope gets 403 insufficient_scope.
const protectedMcp = requireMcpAuth(
	auth,
	async (request, claims) => {
		// Signature, issuer, audience, expiry and scope are verified. Also insist
		// the token is an access token (typ at+jwt), not another JWT we signed.
		if (!isAccessToken(bearerToken(request))) return notAnAccessTokenResponse(MCP_RESOURCE);

		// The token is valid. Now: who is this, for which company, and what is
		// their role right now? The role is looked up in D1 on every request.
		const caller = await resolveCaller(claims);
		if ("status" in caller) return rejectionResponse(caller);

		return mcpHandler.fetch(request, {
			authInfo: toAuthInfo(bearerToken(request), claims, caller, MCP_RESOURCE),
		});
	},
	{ resource: MCP_RESOURCE, requiredScopes: [NOTES_SCOPE] },
);

// Our sign-in pages, shown in the browser while Claude or ChatGPT connect.
const PAGES: Record<string, (request: Request) => Response | Promise<Response>> = {
	[SIGN_IN_PAGE]: renderSignIn,
	[SELECT_COMPANY_PAGE]: renderSelectCompany,
	[CONSENT_PAGE]: renderConsent,
};

export default {
	fetch(request, env, ctx): Promise<Response> | Response {
		const { pathname } = new URL(request.url);

		if (pathname === MCP_ROUTE) {
			// A browser's CORS preflight never carries a token; let the MCP
			// handler answer it so the real request can follow.
			if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
			return protectedMcp(request);
		}

		// Better Auth: sign-in, OAuth (/api/auth/oauth2/*), JWKS, and the
		// discovery documents clients read after a 401:
		//   /.well-known/oauth-protected-resource[/mcp]  which auth server guards /mcp
		//   /.well-known/oauth-authorization-server/api/auth  that server's endpoints
		//   /api/auth/.well-known/openid-configuration  the same, for OIDC clients
		if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/")) {
			return auth.handler(request);
		}

		const renderPage = PAGES[pathname];
		if (renderPage && request.method === "GET") {
			return renderPage(request);
		}

		return new Response(`Not found. The MCP endpoint is ${MCP_ROUTE}.`, { status: 404 });
	},
} satisfies ExportedHandler;
