import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client.ts";
import { createOrder } from "../db/create-order.ts";
import type { TenantContext } from "../tenant/context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { asTable } from "./shared.ts";

const EARLIEST_DATE = "2000-01-01";

const inputSchema = z
	.object({
		customer: z.string().trim().min(1).max(200).describe("The customer's email or exact name, as list_orders shows it. They must already be a customer."),
		items: z
			.array(
				z
					.object({
						product: z.string().trim().min(1).max(200).describe("The product's exact name, as get_sales_summary shows it."),
						quantity: z.number().int().min(1).max(100_000).describe("How many units, a whole number."),
					})
					.strict(),
			)
			.min(1)
			.max(50)
			.describe("The products to order, each once. Don't send prices: today's catalog price is always used."),
		orderDate: z.iso.date().optional().describe("The order's date, as YYYY-MM-DD. Leave out for today (UTC). Set it only when the user names a date."),
		requestId: z
			.string()
			.regex(/^[A-Za-z0-9_-]{8,64}$/, "requestId must be 8 to 64 letters, digits, - or _, such as a UUID.")
			.describe(
				"Your own ID for this one order, such as a new random UUID. Use a new one for each new order. If a call fails or times out, send the same requestId with the same details: it returns the first order instead of making a second.",
			),
	})
	.strict();

const outputSchema = z.object({
	created: z.boolean().describe("True: this call made the order. False: an earlier call with this requestId already had."),
	order: z.object({
		orderNo: z.string(),
		orderDate: z.string(),
		customer: z.string(),
		city: z.string(),
		items: z.array(
			z.object({
				product: z.string(),
				quantity: z.number().int(),
				unitPrice: z.number().describe("The catalog price when the order was made."),
				lineTotal: z.number(),
			}),
		),
		total: z.number().describe("The whole order's value. No currency is recorded."),
	}),
});

/**
 * The one tool that writes. Members and admins may both use it: any role other
 * than those two was already refused by resolveTenant, which reads the role
 * fresh from D1 on every request.
 */
export function registerCreateOrder(server: McpServer, ctx: TenantContext, run: RunTool): void {
	server.registerTool(
		"create_order",
		{
			title: "Create an order",
			description:
				"Record a new sales order for one of the user's company's existing customers. This saves real data and can't be undone with these tools, so call it only when the user has asked for the order and the customer, products and quantities are clear: if any is missing or a guess, ask first. Prices come from the catalog. It can't change or cancel an order, or add a customer or product. Afterwards, tell the user the order number and total.",
			inputSchema,
			outputSchema,
			// Not destructive: it only adds, and never changes or removes a row.
			// Idempotent: the same requestId has no further effect.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async (asked) =>
			run(
				"create_order",
				"The order may or may not have been saved. Call create_order again with the same requestId and the same details: it can't make a duplicate. If it fails again, tell the user, and check list_orders before trying later.",
				async () => {
					if (asked.orderDate) {
						// Somewhere it is already tomorrow, so allow one day ahead of UTC.
						const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
						if (asked.orderDate < EARLIEST_DATE || asked.orderDate > latest) {
							return toolError(`orderDate must be between ${EARLIEST_DATE} and ${latest}. Nothing was saved. Check the date with the user.`);
						}
					}

					const result = await forTenant(ctx, (db) => createOrder(db, ctx.userId, asked), { write: true });
					if ("problem" in result) return toolError(`No order was created. ${result.problem}`);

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
