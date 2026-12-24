import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./auth/caller.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListOrders } from "./tools/list-orders.ts";
import { registerWhoAmI } from "./tools/who-am-i.ts";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing a request
 * touches outlives it. Never cache the returned server in module scope: one
 * Worker isolate serves many requests at once, and a shared server would mix
 * their state.
 *
 * `caller` is who is calling: user ID, the company chosen when they connected
 * (from the verified token) and their current role (from D1, this request).
 * It is built in index.ts after the token is verified, and every tool that
 * needs identity gets it from here, never from its own arguments. The sales
 * tools reach Neon only through src/db/, whose client fills in caller.orgId
 * for every query on business tables.
 */
export function createServer(caller: Caller): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-06",
		version: "0.6.0",
	});

	// Identity from the verified token and D1, never from the model.
	registerWhoAmI(server, caller);
	// Admin-only. Listed for everyone, but the handler checks the caller's
	// current role on every call: hiding a tool doesn't stop a direct call.
	registerListCompanyMembers(server, caller);

	// Sales data in Neon. All fixed SQL, all for caller.orgId. Every tool here
	// only reads, except create_order.
	registerDescribeSchema(server, caller);
	registerListOrders(server, caller);
	registerGetSalesSummary(server, caller);
	registerAnswerBusinessQuestion(server, caller);
	registerCompareDesigns(server, caller);
	registerCreateOrder(server, caller);

	return server;
}
