import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// The one path MCP clients call. Kept in one place so the handler and the
// router below can't disagree.
const MCP_ROUTE = "/mcp";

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

export default {
	fetch(request, env, ctx): Promise<Response> | Response {
		const { pathname } = new URL(request.url);

		if (pathname === MCP_ROUTE) {
			return mcpHandler(request, env, ctx);
		}

		return new Response(`Not found. The MCP endpoint is ${MCP_ROUTE}.`, { status: 404 });
	},
} satisfies ExportedHandler;
