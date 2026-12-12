import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// The one path MCP clients call. Kept in one place so the handler and the
// router below can't disagree.
const MCP_ROUTE = "/mcp";

// The handler is created once, when the isolate starts. It holds only
// configuration and the factory, never request data, so sharing it is safe.
// It calls createServer() for every request it answers on /mcp.
const mcpHandler = createMcpHandler(createServer, { route: MCP_ROUTE });

export default {
	fetch(request, env, ctx): Promise<Response> | Response {
		const { pathname } = new URL(request.url);

		if (pathname === MCP_ROUTE) {
			return mcpHandler(request, env, ctx);
		}

		return new Response(`Not found. The MCP endpoint is ${MCP_ROUTE}.`, { status: 404 });
	},
} satisfies ExportedHandler;
