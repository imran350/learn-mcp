import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { toolContext, type ToolContext } from "../../src/tools/context.ts";
import { parseTenantContext } from "../../src/tenant/context.ts";

// Asks a real server over MCP. Only the sign-in is left out, so this is for
// what needs no database.

export const tenant = parseTenantContext({ orgId: "org-unit", userId: "user-unit", role: "member", tier: "shared", binding: null, clientId: "unit", requestId: "unit-1" });
export const toolCtx = toolContext(tenant);

/** The same caller, with a database that holds this one row, or none, whatever is asked. */
export const withRow = (row?: Record<string, unknown>): ToolContext => ({
	...toolCtx,
	forTenant: (run) => run({ orgId: toolCtx.orgId, catalogQuery: async () => [], companyQuery: async <Row>() => (row ? [row as Row] : []) }),
});

export type Reply = { result?: Record<string, unknown>; error?: { code: number; message: string } };
export type Ask = (method: string, params?: Record<string, unknown>) => Promise<Reply>;

/** `makeServer` is called for every request, as in src/index.ts. */
export function asking(makeServer: () => McpServer): Ask {
	const handler = createMcpHandler(makeServer, { route: "/mcp" });
	return async (method, params = {}) => {
		const response = await handler.fetch(
			new Request("http://localhost:5173/mcp", {
				method: "POST",
				headers: {
					Host: "localhost:5173",
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
					"MCP-Protocol-Version": "2026-07-28",
					"Mcp-Method": method,
					...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method,
					params: {
						...params,
						_meta: {
							"io.modelcontextprotocol/protocolVersion": "2026-07-28",
							"io.modelcontextprotocol/clientCapabilities": {},
							"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
						},
					},
				}),
			}),
		);
		return response.json();
	};
}
