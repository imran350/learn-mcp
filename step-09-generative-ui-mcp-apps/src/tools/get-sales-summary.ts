import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { GROUPINGS, GROUPS, QUESTIONS, summarizeSales } from "../db/questions.ts";
import { pageUri } from "../widgets/pages.ts";
import type { ToolContext } from "./context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { salesSummarySchema } from "./results.ts";
import { asTable, fromInput, periodProblem, toInput } from "./shared.ts";

const inputSchema = z
	.object({
		groupBy: z.enum(GROUPS).describe("month: oldest first. product or customer: highest revenue first."),
		from: fromInput,
		to: toInput,
		limit: z.number().int().min(1).max(50).default(24).describe("The most rows to return. The totals always cover everything."),
	})
	.strict();

/** Totals by month, product or customer, with the overall total beside them. */
export function registerGetSalesSummary(server: McpServer, ctx: ToolContext, run: RunTool): void {
	registerAppTool(
		server,
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Add up the user's company's sales by month, product or customer for any period, with the overall number of orders and revenue. Use this for totals, trends, and best-selling products or customers, and never estimate or add these up yourself. To compare two periods, call it once for each. Some apps also show the answer as a chart with every number; there, say what stands out instead of repeating them all. To see individual orders use list_orders. For anything else, such as categories, cities, slow products, quiet customers or price changes, use answer_business_question.",
			inputSchema,
			outputSchema: salesSummarySchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: { ui: { resourceUri: pageUri("sales-chart") } },
		},
		async ({ groupBy, from, to, limit }) =>
			run(
				"get_sales_summary",
				"Nothing was changed. Try once more, then tell the user the sales database is unavailable.",
				async () => {
					const problem = periodProblem(from, to);
					if (problem) return toolError(problem);

					const summary = await ctx.forTenant((db) => summarizeSales(db, groupBy, { from, to, limit }));

					let text: string;
					if (summary.firstOrderDate === null) text = "This company has no orders yet, so there is nothing to summarize.";
					else if (summary.rows.length === 0)
						text = `No sales in that period. This company's orders run from ${summary.firstOrderDate} to ${summary.lastOrderDate}.`;
					else {
						text = `${summary.totalOrders} orders worth ${summary.totalRevenue} in all. ${QUESTIONS[GROUPINGS[groupBy]].meaning}\n${asTable(summary.rows)}`;
						if (summary.truncated) {
							text += `\nMore rows exist, worth ${summary.revenueNotShown}. `;
							// Months run oldest first, so the ones cut off are the newest.
							text += groupBy === "month" ? "These are the earliest months: set from to see later ones." : "Raise limit to see them.";
						}
					}
					return { content: [{ type: "text", text }], structuredContent: { groupBy, ...summary } };
				},
			),
	);
}
