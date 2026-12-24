import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { forTenant } from "../db/client.ts";
import { GROUPINGS, GROUPS, QUESTIONS, summarizeSales } from "../db/questions.ts";
import { toolError, withDbErrors } from "./errors.ts";
import { asTable, fromInput, periodProblem, toInput } from "./shared.ts";

const inputSchema = z
	.object({
		groupBy: z.enum(GROUPS).describe("month: oldest first. product or customer: highest revenue first."),
		from: fromInput,
		to: toInput,
		limit: z.number().int().min(1).max(50).default(24).describe("The most rows to return. The totals always cover everything."),
	})
	.strict();

const outputSchema = z.object({
	groupBy: z.enum(GROUPS),
	rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).describe("One row per group. Money has no currency recorded."),
	totalOrders: z.number().int().describe("All orders in the period, including any behind rows not shown."),
	totalRevenue: z.number().describe("All revenue in the period, including any behind rows not shown."),
	revenueNotShown: z.number().describe("The part of totalRevenue that belongs to groups left out by limit. 0 when every group is shown."),
	truncated: z.boolean().describe("True when there are more groups than the limit."),
	firstOrderDate: z.string().nullable().describe("The company's first order date, whatever period was asked for. Null means it has no orders."),
	lastOrderDate: z.string().nullable().describe("The company's latest order date, whatever period was asked for."),
});

/** Totals by month, product or customer, with the overall total beside them. */
export function registerGetSalesSummary(server: McpServer, caller: Caller): void {
	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Add up the user's company's sales by month, product or customer for any period, with the overall number of orders and revenue. Use this for totals, trends, and best-selling products or customers, and never estimate or add these up yourself. To compare two periods, call it once for each. To see individual orders use list_orders. For anything else, such as categories, cities, slow products, quiet customers or price changes, use answer_business_question.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ groupBy, from, to, limit }) => {
			const problem = periodProblem(from, to);
			if (problem) return toolError(problem);

			return withDbErrors(
				caller,
				"get_sales_summary",
				"Nothing was changed. Try once more, then tell the user the sales database is unavailable.",
				async () => {
					const summary = await forTenant(caller, (db) => summarizeSales(db, groupBy, { from, to, limit }));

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
			);
		},
	);
}
