import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { decodeCursor, encodeCursor, listOrders, type OrderFilters } from "../db/orders.ts";
import { pageUri } from "../widgets/pages.ts";
import type { ToolContext } from "./context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { orderListSchema } from "./results.ts";
import { asTable, fromInput, ONLY_PART, periodProblem, toInput } from "./shared.ts";

const nameFilter = z.string().trim().min(1).max(80).optional();

const inputSchema = z
	.object({
		from: fromInput,
		to: toInput,
		customer: nameFilter.describe("Only orders from customers whose name contains this text, such as 'al-noor'. Set it whenever the user asks about one customer's orders. Capitals don't matter."),
		product: nameFilter.describe("Only orders with a product whose name contains this text, such as 'shelf'. Set it whenever the user asks about one product's orders. Capitals don't matter."),
		limit: z.number().int().min(1).max(50).default(20).describe("Orders per page."),
		cursor: z
			.string()
			.min(1)
			.max(2000)
			.optional()
			.describe("nextCursor from the previous page, copied exactly, to get the page after it. Leave out for the first page."),
	})
	.strict();

/** Which filters apply: the cursor's own, unless the call repeats them differently. */
function filtersFor(asked: OrderFilters, fromCursor?: OrderFilters): OrderFilters | "changed" {
	if (!fromCursor) return asked;
	const names = ["from", "to", "customer", "product"] as const;
	return names.some((name) => asked[name] !== undefined && asked[name] !== fromCursor[name]) ? "changed" : fromCursor;
}

/** One page of orders, newest first. Only headers and totals, to stay small. */
export function registerListOrders(server: McpServer, ctx: ToolContext, run: RunTool): void {
	registerAppTool(
		server,
		"list_orders",
		{
			title: "List orders",
			description:
				"Show the user's company's individual orders as a table, newest first, with the date, customer, city, number of products and total of each. Use it whenever the user asks to see, list, find or browse orders, optionally of one customer, product or period. An answer usually holds only part of the list. So when the user then asks for one customer's orders, or a product's or a period's, call this again with that filter, even if some of those orders are already on screen or in an earlier answer: picking them out of those rows misses the rest. Every answer also gives the number and value of all matching orders, so don't fetch more pages just to count or add up. Where the app draws the table, the user can page through it there: say what stands out, and don't write the orders out again. For totals, trends or best sellers use get_sales_summary, which draws a chart.",
			inputSchema,
			outputSchema: orderListSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			// The page that shows the result. An app without screens ignores this and uses the text.
			_meta: { ui: { resourceUri: pageUri("orders-table") } },
		},
		async ({ limit, cursor, ...asked }) =>
			run(
				"list_orders",
				"Nothing was changed. Try once more, then tell the user the sales database is unavailable.",
				async () => {
					const after = cursor === undefined ? undefined : decodeCursor(cursor);
					if (cursor !== undefined && !after) {
						return toolError("That cursor isn't valid. Copy nextCursor exactly as list_orders returned it, or leave cursor out to start at the first page.");
					}
					// Doesn't say which of the two differs, or whose cursor it is.
					if (after && (after.orgId !== ctx.orgId || after.userId !== ctx.userId)) {
						return toolError("That cursor was made for a different connection, so it can't be used here. Leave cursor out to start at the first page.");
					}
					const filters = filtersFor(asked, after?.filters);
					if (filters === "changed") {
						return toolError("The filters changed since that cursor was made. Leave cursor out to start a new list, or repeat the same filters.");
					}
					const problem = periodProblem(filters.from, filters.to);
					if (problem) return toolError(problem);

					const page = await ctx.forTenant((db) => listOrders(db, filters, limit, after));
					const nextCursor = page.next ? encodeCursor({ orgId: ctx.orgId, userId: ctx.userId, ...page.next, filters }) : null;

					let text: string;
					if (page.matchingOrders === 0) text = "No orders match. Try a wider period, or part of the name.";
					else if (page.orders.length === 0) text = `No more orders: that was the last of ${page.matchingOrders}.`;
					else {
						text = `${page.orders.length} of ${page.matchingOrders} matching orders, worth ${page.matchingTotal} in all, newest first.\n${asTable(page.orders)}`;
						// Beside the rows as well as in the description, because this is where a model picks from them.
						if (page.orders.length < page.matchingOrders) text += `\n${ONLY_PART}`;
						// Clients differ on whether the model sees structuredContent, so the text has the cursor too.
						text += nextCursor ? `\nFor the next page, call again with cursor: ${nextCursor}` : "\nThis is the last page.";
					}
					const { orders, matchingOrders, matchingTotal } = page;
					return { content: [{ type: "text", text }], structuredContent: { orders, nextCursor, matchingOrders, matchingTotal } };
				},
			),
	);
}
