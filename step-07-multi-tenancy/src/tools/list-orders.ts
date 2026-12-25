import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client.ts";
import { decodeCursor, encodeCursor, listOrders, type OrderFilters } from "../db/orders.ts";
import type { TenantContext } from "../tenant/context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { asTable, fromInput, periodProblem, toInput } from "./shared.ts";

const nameFilter = z.string().trim().min(1).max(80).optional();

const inputSchema = z
	.object({
		from: fromInput,
		to: toInput,
		customer: nameFilter.describe("Only orders from customers whose name contains this text, such as 'al-noor'. Capitals don't matter."),
		product: nameFilter.describe("Only orders with a product whose name contains this text, such as 'shelf'. Capitals don't matter."),
		limit: z.number().int().min(1).max(50).default(20).describe("Orders per page."),
		cursor: z
			.string()
			.min(1)
			.max(2000)
			.optional()
			.describe("nextCursor from the previous page, copied exactly, to get the page after it. Leave out for the first page."),
	})
	.strict();

const outputSchema = z.object({
	orders: z.array(
		z.object({
			orderNo: z.string(),
			orderDate: z.string(),
			customer: z.string(),
			city: z.string(),
			lines: z.number().int().describe("How many different products are on the order."),
			total: z.number().describe("The whole order's value. No currency is recorded."),
		}),
	),
	nextCursor: z.string().nullable().describe("Pass this as cursor for the next page. Null means this is the last page."),
	matchingOrders: z.number().int().describe("Orders that match the filters, on all pages."),
	matchingTotal: z.number().describe("The value of all those orders."),
});

/** Which filters apply: the cursor's own, unless the call repeats them differently. */
function filtersFor(asked: OrderFilters, fromCursor?: OrderFilters): OrderFilters | "changed" {
	if (!fromCursor) return asked;
	const names = ["from", "to", "customer", "product"] as const;
	return names.some((name) => asked[name] !== undefined && asked[name] !== fromCursor[name]) ? "changed" : fromCursor;
}

/** One page of orders, newest first. Only headers and totals, to stay small. */
export function registerListOrders(server: McpServer, ctx: TenantContext, run: RunTool): void {
	server.registerTool(
		"list_orders",
		{
			title: "List orders",
			description:
				"List the user's company's individual orders, newest first, with the date, customer, city, number of lines and total of each. Use it to find or browse orders, optionally by period, customer or product. Every page also gives the number and value of all matching orders, so don't fetch more pages just to count or add up. Get another page only when the user needs more orders. For totals by month, product or customer use get_sales_summary.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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

					const page = await forTenant(ctx, (db) => listOrders(db, filters, limit, after));
					const nextCursor = page.next ? encodeCursor({ orgId: ctx.orgId, userId: ctx.userId, ...page.next, filters }) : null;

					let text: string;
					if (page.matchingOrders === 0) text = "No orders match. Try a wider period, or part of the name.";
					else if (page.orders.length === 0) text = `No more orders: that was the last of ${page.matchingOrders}.`;
					else {
						text = `${page.orders.length} of ${page.matchingOrders} matching orders, worth ${page.matchingTotal} in all, newest first.\n${asTable(page.orders)}`;
						// Clients differ on whether the model sees structuredContent, so the text has the cursor too.
						text += nextCursor ? `\nFor the next page, call again with cursor: ${nextCursor}` : "\nThis is the last page.";
					}
					const { orders, matchingOrders, matchingTotal } = page;
					return { content: [{ type: "text", text }], structuredContent: { orders, nextCursor, matchingOrders, matchingTotal } };
				},
			),
	);
}
