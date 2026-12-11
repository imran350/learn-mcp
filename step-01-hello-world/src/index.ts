import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// The handler is created once, when the isolate starts. It holds only
// configuration and the factory, never request data, so sharing it is safe.
// It calls createServer() for every request it answers on /mcp.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
	fetch(request, env, ctx): Promise<Response> | Response {
		const { pathname } = new URL(request.url);

		if (pathname === "/mcp") {
			return mcpHandler(request, env, ctx);
		}

		return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
	},
} satisfies ExportedHandler;
