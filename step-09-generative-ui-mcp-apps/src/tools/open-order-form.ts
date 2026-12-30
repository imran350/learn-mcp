import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { orderFormData } from "../db/order-form.ts";
import { pageUri } from "../widgets/pages.ts";
import type { ToolContext } from "./context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { orderFormSchema } from "./results.ts";
import { asTable, MOST_ITEMS, orderDateProblem, orderedProduct, orderedQuantity } from "./shared.ts";

const inputSchema = z
	.object({
		customer: z.string().trim().min(1).max(200).optional().describe("The customer's name or part of it, or their email, if the user said it."),
		items: z
			.array(
				z
					.object({
						product: orderedProduct.describe("The product's name, or part of it."),
						quantity: orderedQuantity.optional(),
					})
					.strict(),
			)
			.max(MOST_ITEMS)
			.default([])
			.describe("The products the user already named."),
		orderDate: z.iso.date().optional().describe("The order's date, as YYYY-MM-DD, if the user named one. The form starts at today."),
	})
	.strict();

/**
 * Opens the order form, and changes nothing. The form itself calls create_order
 * when the user presses its button, with the requestId made here: a form that is
 * sent twice, or opened again in an old chat, still makes only one order.
 */
export function registerOpenOrderForm(server: McpServer, ctx: ToolContext, run: RunTool): void {
	registerAppTool(
		server,
		"open_order_form",
		{
			title: "Open the order form",
			description:
				"Open a form in the chat for recording a new sales order: the user chooses the customer, products and quantities, sees the total, and saves it there. Use it when the user wants to record, add or place an order but hasn't said the customer and every product and quantity, or asks for a form. Open it right away instead of asking for the missing details first, and pass on whatever they already said: it is filled in for them. If they gave every detail, call create_order instead. This only opens the form and saves nothing. The form saves the order itself, so don't call create_order for the same order.",
			inputSchema,
			outputSchema: orderFormSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: { ui: { resourceUri: pageUri("order-form") } },
		},
		async ({ customer: askedCustomer, items, orderDate }) =>
			run("open_order_form", "Nothing was changed. Try once more, then tell the user the sales database is unavailable.", async () => {
				const problem = orderDateProblem(orderDate);
				if (problem) return toolError(problem);

				const { customer, named, ...lists } = await ctx.forTenant((db) => orderFormData(db, { customer: askedCustomer, products: items.map((item) => item.product) }));
				const notFound = [...(askedCustomer !== undefined && !customer ? [askedCustomer] : []), ...items.filter((_, i) => !named[i]).map((item) => item.product)];
				const form = {
					requestId: crypto.randomUUID(),
					...lists,
					filledIn: {
						customer: customer && (customer.email ?? customer.name),
						items: items.map((item, i) => ({ product: named[i]?.name ?? null, quantity: item.quantity ?? null })),
						orderDate: orderDate ?? null,
					},
					notFound,
				};

				let text: string;
				if (form.customers.length === 0 || form.products.length === 0) {
					text = `This company has no ${form.customers.length === 0 ? "customers" : "products"} yet, so there is nothing to order. These tools can't add any.`;
				} else {
					// For an app that shows no form, and for a model that sees only the text.
					text = [
						"The user can fill in the form and save the order there. If this app shows no form, ask for what is missing in the chat, then call create_order with this requestId:",
						form.requestId,
						...(notFound.length > 0 ? [`Not filled in, because these fit nothing or more than one name: ${notFound.join("; ")}.`] : []),
						`Customers${form.customersNotListed > 0 ? `, without ${form.customersNotListed} more` : ""}:`,
						asTable(form.customers),
						`Products${form.productsNotListed > 0 ? `, without ${form.productsNotListed} more` : ""}:`,
						asTable(form.products),
					].join("\n");
				}
				return { content: [{ type: "text", text }], structuredContent: form };
			}),
	);
}
