import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { auth, MCP_RESOURCE } from "./auth/index.ts";
import { AUTH_BASE_PATH, CONSENT_PAGE, INVITATIONS_PAGE, MCP_PATH, SALES_SCOPE, SELECT_COMPANY_PAGE, SIGN_IN_PAGE } from "./auth/options.ts";
import {
	isAccessToken,
	notAnAccessTokenResponse,
	rejectionResponse,
	type RequestScope,
	scopeFromAuthInfo,
	toAuthInfo,
} from "./auth/token.ts";
import { logCall, logCallsNotRun, toolsAskedFor } from "./call-log.ts";
import { renderConsent, renderInvitations, renderSelectCompany, renderSignIn } from "./pages.ts";
import { createServer } from "./server.ts";
import { resolveTenant } from "./tenant/context.ts";

// The one path MCP clients call. Shared with the auth config, so the token's
// audience and the route below can't disagree.
const MCP_ROUTE = MCP_PATH;

// The handler is created once, when the isolate starts. It holds only
// configuration and the factory, never request data, so sharing it is safe.
// It calls the factory for every request it answers on /mcp, and the factory
// reads that request's tenant context from the verified auth info passed below.
const mcpHandler = createMcpHandler(({ authInfo }) => createServer(scopeFromAuthInfo(authInfo)), {
	route: MCP_ROUTE,
});

/** The raw access token, for the SDK's AuthInfo (requireMcpAuth already checked it). */
function bearerToken(request: Request): string {
	const header = request.headers.get("Authorization") ?? "";
	return header.replace(/^(Bearer|DPoP)\s+/i, "");
}

/**
 * Runs `done` once the response is complete. A JSON response already is. Older
 * clients get a stream, which is handed over before the tool has finished.
 */
function whenComplete(response: Response, done: () => void): Response {
	if (!response.body || !response.headers.get("Content-Type")?.includes("text/event-stream")) {
		done();
		return response;
	}
	return new Response(response.body.pipeThrough(new TransformStream({ flush: done })), response);
}

// Every /mcp request (except CORS preflight) goes through requireMcpAuth first.
// It checks the token's signature against our JWKS, its issuer, its audience
// (it must be made for MCP_RESOURCE, not another server), its expiry and that
// it carries the sales scope. With no token, or a bad one, it answers 401 with
// a WWW-Authenticate header pointing at /.well-known/oauth-protected-resource/mcp,
// which is how Claude and ChatGPT discover where to sign the user in. A token
// without the sales scope gets 403 insufficient_scope.
const protectedMcp = requireMcpAuth(
	auth,
	async (request, claims) => {
		// Signature, issuer, audience, expiry and scope are verified. Also insist
		// the token is an access token (typ at+jwt), not another JWT we signed.
		const token = bearerToken(request);
		if (!isAccessToken(token)) return notAnAccessTokenResponse(MCP_RESOURCE);
		const asked = await toolsAskedFor(request);

		// The token is valid. Now: who is this, for which company, what is their
		// role right now, and which database holds that company's data? Resolved
		// once here, and used for the whole request.
		const ctx = await resolveTenant(claims);
		if ("status" in ctx) {
			// 403: this person may not. 503: something on our side is broken.
			const outcome = ctx.status === 403 ? "refused" : "failed";
			// One line even when no tool was asked for: a removed member's app
			// usually starts by listing the tools.
			for (const tool of asked.length > 0 ? asked : [undefined]) logCall(ctx.who, { tool, outcome, code: ctx.code, cause: ctx.cause });
			return rejectionResponse(ctx);
		}

		const scope: RequestScope = { ctx, ran: [] };
		const response = await mcpHandler.fetch(request, { authInfo: toAuthInfo(token, claims, scope, MCP_RESOURCE) });
		if (asked.length === 0) return response;
		return whenComplete(response, () => logCallsNotRun(ctx, asked, scope.ran));
	},
	{ resource: MCP_RESOURCE, requiredScopes: [SALES_SCOPE] },
);

// Our pages: three shown in the browser while Claude or ChatGPT connect, and
// one where an invited person accepts.
const PAGES: Record<string, (request: Request) => Response | Promise<Response>> = {
	[SIGN_IN_PAGE]: renderSignIn,
	[SELECT_COMPANY_PAGE]: renderSelectCompany,
	[CONSENT_PAGE]: renderConsent,
	[INVITATIONS_PAGE]: renderInvitations,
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
