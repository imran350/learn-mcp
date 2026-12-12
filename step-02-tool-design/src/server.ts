import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time.ts";
import { registerGreet } from "./tools/greet.ts";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing a request
 * touches outlives it. Never cache the returned server in module scope: one
 * Worker isolate serves many requests at once, and a shared server would mix
 * their state.
 */
export function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-02",
		version: "0.1.0",
	});

	registerGreet(server);
	registerGetTime(server);

	return server;
}
