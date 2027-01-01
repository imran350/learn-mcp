import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type FormCustomer, orderFormData } from "../db/order-form.ts";
import { pageUri } from "../widgets/pages.ts";
import type { ToolContext } from "./context.ts";
import { type RunTool, toolError } from "./errors.ts";
import { type OrderForm, orderFormSchema } from "./results.ts";
import { asTable, MOST_ITEMS, orderDateProblem, orderedProduct, orderedQuantity } from "./shared.ts";

const inputSchema = z
	.object({
		customer: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.optional()
			.describe(
				"The customer the user named: a name or part of it, or an email. Always send it when they named one, even if it is all they said, or the form opens with no customer chosen. Leave it out only when they named nobody.",
			),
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
 * What the form already has, in words. Without this a model can only see that
 * nothing went wrong, and it has told a user that the customer was filled in
 * when the field was empty.
 */
function alreadyIn(customer: FormCustomer | null, asked: string | undefined, { items, orderDate }: OrderForm["filledIn"]): string {
	const chosen = [
		...(customer ? [`the customer ${customer.name}, ${customer.city}`] : []),
		...items.flatMap(({ product, quantity }) => (product ? [quantity === null ? product : `${quantity} of ${product}`] : [])),
		...(orderDate ? [`the date ${orderDate}`] : []),
	];
	const none = asked === undefined ? "No customer was sent, so that field is empty and the user has to choose one there." : "The customer field is empty, so the user has to choose one there.";
	return [chosen.length > 0 ? `Filled in: ${chosen.join("; ")}.` : "Nothing is filled in yet.", ...(customer ? [] : [none, "Don't say that a customer is filled in."])].join(" ");
}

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
				'Use this to open a form in the chat when the user wants to record, add, enter or place an order, as in "I want to record an order for ...". Call it right away, even if they said only the customer or nothing else: don\'t ask for products or quantities first, and don\'t make a form of your own. This one has the company\'s own customers, products and catalog prices to choose from, shows the total, and saves the order itself, once. Send whatever the user already said, above all the customer, and it is filled in. Do not use it when they already gave the customer and every product and quantity: call create_order then. Opening the form saves nothing. The user saves it there, so don\'t call create_order for the same order.',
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
						alreadyIn(customer, askedCustomer, form.filledIn),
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
