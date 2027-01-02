import { McpServer } from "@modelcontextprotocol/server";
import type { RequestScope } from "./auth/token.ts";
import { registerSkills } from "./skills/register.ts";
import { registerAddPolicyDocument } from "./tools/add-policy-document.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { toolContext } from "./tools/context.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { toolRunner } from "./tools/errors.ts";
import { registerFindProducts } from "./tools/find-products.ts";
import { registerGetCompanySettings } from "./tools/get-company-settings.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerInviteMember } from "./tools/invite-member.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListMyCompanies } from "./tools/list-my-companies.ts";
import { registerListOrders } from "./tools/list-orders.ts";
import { registerOpenOrderForm } from "./tools/open-order-form.ts";
import { registerRemoveMember } from "./tools/remove-member.ts";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy.ts";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook.ts";
import { registerUpdateCompanySettings } from "./tools/update-company-settings.ts";
import { registerWhoAmI } from "./tools/who-am-i.ts";
import { registerWidgets } from "./widgets/register.ts";

/**
 * What a model reads about the server as a whole, beside each tool's own
 * description. It is part of the MCP standard, but an app may ignore it, so it
 * only repeats what matters most: these tools bring their own screens. An app
 * that can draw forms and charts itself would otherwise make one up, without the
 * company's products in it. Kept short, because an app may read only the start.
 */
export const INSTRUCTIONS =
	"One company's sales data. Three tools show it in the chat on their own screens, so call them instead of drawing a form, table or chart yourself. New order: call open_order_form at once, with the customer if the user named one, and don't ask for products first. Orders: list_orders shows a table; call it again with its filters for each new question. Totals, best sellers or trends: get_sales_summary draws a chart. If the app shows no such screens, answer from the tools' text.";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing a request
 * touches outlives it. Never cache the returned server in module scope: one
 * Worker isolate serves many requests at once, and a shared server would mix
 * their state.
 *
 * `tenant` is the tenant context: the user, the company chosen when they
 * connected (from the verified token), and their role and tier, looked up for
 * this request. Tools get `ctx`, the same without the tier, from here and never
 * from their own arguments, and any prompt or resource with company data must too.
 * The widget pages have none, so registerWidgets doesn't get it.
 * `run` is what each tool does its work in, so every call is logged the same way.
 *
 * The sales tools reach Neon only through ctx.forTenant(), which picks the
 * company's database and fills in the company for every query on business tables.
 */
export function createServer({ ctx: tenant, ran }: RequestScope): McpServer {
	const ctx = toolContext(tenant);
	const run = toolRunner(ctx, ran);
	const server = new McpServer({ name: "learn-mcp-step-10", version: "0.10.0" }, { instructions: INSTRUCTIONS });

	// Identity from the verified token and D1, never from the model.
	registerWhoAmI(server, ctx, run);
	registerListMyCompanies(server, ctx, run);
	registerGetCompanySettings(server, ctx, run);
	// Admin-only. Listed for everyone, but each handler checks the user's
	// current role on every call: hiding a tool doesn't stop a direct call.
	registerListCompanyMembers(server, ctx, run);
	registerInviteMember(server, ctx, run);
	registerRemoveMember(server, ctx, run);
	registerUpdateCompanySettings(server, ctx, run);
	registerUpdateCompanyPlaybook(server, ctx, run);

	// Sales data in Neon. All fixed SQL, all for ctx.orgId. Every tool here
	// only reads, except create_order.
	registerDescribeSchema(server, ctx, run);
	registerListOrders(server, ctx, run);
	registerGetSalesSummary(server, ctx, run);
	registerAnswerBusinessQuestion(server, ctx, run);
	registerCompareDesigns(server, ctx, run);
	registerOpenOrderForm(server, ctx, run);
	registerCreateOrder(server, ctx, run);

	// Search by meaning, in the same database and under the same policies.
	registerSearchSalesPolicy(server, ctx, run);
	registerFindProducts(server, ctx, run);
	// Admin-only, like the five above.
	registerAddPolicyDocument(server, ctx, run);

	// The pages that some of the tools above open in the chat.
	registerWidgets(server);

	// How to do a whole job with the tools above, and what this caller's own company
	// has decided about it. An app loads one when a request fits it.
	registerSkills(server, ctx);

	return server;
}
