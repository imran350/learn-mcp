import { createMcpHandler } from "agents/mcp/server";
import { auth } from "./auth/index.ts";
import { AUTH_BASE_PATH, CONSENT_PAGE, MCP_PATH, SELECT_COMPANY_PAGE, SIGN_IN_PAGE } from "./auth/options.ts";
import { renderConsent, renderSelectCompany, renderSignIn } from "./pages.ts";
import { createServer } from "./server.ts";

// The one path MCP clients call. Shared with the auth config, so the token's
// audience and the route below can't disagree.
const MCP_ROUTE = MCP_PATH;

// The handler is created once, when the isolate starts. It holds only
// configuration and the factory, never request data, so sharing it is safe.
// It calls createServer() for every request it answers on /mcp.
//
// The handler also owns the change feed that subscriptions/listen streams read.
// Each server it builds gets a callback that publishes "the resource list
// changed" on that feed. The callback refers to mcpHandler lazily, only when a
// note is created or deleted, by which time mcpHandler is set.
//
// The feed is an in-memory bus inside this isolate, so a notice reaches only
// listen streams held open by this same isolate. See NOTES.md for why that is
// enough for this step.
const mcpHandler = createMcpHandler(() => createServer(() => mcpHandler.notify.resourcesChanged()), {
	route: MCP_ROUTE,
});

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
			// Prompt 5 wraps this in requireMcpAuth. Until then it is still open.
			return mcpHandler(request, env, ctx);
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
