import type { McpUiToolMeta } from "@modelcontextprotocol/ext-apps";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder } from "../db/create-order.ts";
import type { ToolContext } from "./context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { createdOrderSchema, NOT_CREATED } from "./results.ts";
import { asTable, MOST_ITEMS, orderDateProblem, orderedProduct, orderedQuantity } from "./shared.ts";

const inputSchema = z
	.object({
		customer: z.string().trim().min(1).max(200).describe("The customer's email or exact name, as list_orders shows it. They must already be a customer."),
		items: z
			.array(
				z
					.object({
						product: orderedProduct.describe("The product's exact name, as get_sales_summary shows it."),
						quantity: orderedQuantity,
					})
					.strict(),
			)
			.min(1)
			.max(MOST_ITEMS)
			.describe("The products to order, each once. Don't send prices: today's catalog price is always used."),
		orderDate: z.iso.date().optional().describe("The order's date, as YYYY-MM-DD. Leave out for today (UTC). Set it only when the user names a date."),
		requestId: z
			.string()
			.regex(/^[A-Za-z0-9_-]{8,64}$/, "requestId must be 8 to 64 letters, digits, - or _, such as a UUID.")
			.describe(
				"The ID for this one order: the one open_order_form returned, or a new random UUID of your own. Use a new one for each new order, and never make it from the order's details, such as the customer or date: a later order could get the same one, and would then not be saved. If a call fails or times out, send the same requestId with the same details: it returns the first order instead of making a second.",
			),
	})
	.strict();

/**
 * The one tool that writes. Members and admins may both use it: any role other
 * than those two was already refused by resolveTenant, which reads the role
 * fresh from D1 on every request.
 */
export function registerCreateOrder(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Record a new sales order for one of the user's company's existing customers. This saves real data and can't be undone with these tools, so call it only when the user has asked for the order and the customer, products and quantities are clear. If any is missing or a guess, don't ask for it in the chat: call open_order_form instead, so the user can fill in the rest there. Prices come from the catalog. It can't change or cancel an order, or add a customer or product. Afterwards, tell the user the order number and total.",
			inputSchema,
			outputSchema: createdOrderSchema,
			// Not destructive: it only adds, and never changes or removes a row.
			// Idempotent: the same requestId has no further effect.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			// The standard's default, said out loud: the order form calls this too, not only the model.
			_meta: { ui: { visibility: ["model", "app"] } satisfies McpUiToolMeta },
		},
		async (asked) =>
			run(
				"create_order",
				"The order may or may not have been saved. Call create_order again with the same requestId and the same details: it can't make a duplicate. If it fails again, tell the user, and check list_orders before trying later.",
				async () => {
					const problem = orderDateProblem(asked.orderDate);
					if (problem) return toolError(`${NOT_CREATED} ${problem}`);

					const result = await ctx.forTenant((db) => createOrder(db, ctx.userId, asked), { write: true });
					if ("problem" in result) return toolError(`${NOT_CREATED} ${result.problem}`);

					const { created, order } = result;
					const text = [
						created ? `Created order ${order.orderNo}.` : `Order ${order.orderNo} already existed for this requestId, so no new order was made.`,
						`${order.customer}, ${order.city}, ${order.orderDate}. Total ${order.total}.`,
						asTable(order.items),
					].join("\n");
					return { content: [{ type: "text", text }], structuredContent: { created, order } };
				},
			),
	);
}
