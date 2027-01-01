import { z } from "zod";

/**
 * The results that a widget shows. The tool promises this shape, and the page
 * checks what it gets against the same schema, so the two can't drift apart.
 *
 * Only Zod is imported here: everything this file imports ends up in the page.
 */

/** list_orders, shown by the orders table. */
export const orderListSchema = z.object({
	orders: z
		.array(
			z.object({
				orderNo: z.string(),
				orderDate: z.string(),
				customer: z.string(),
				city: z.string(),
				lines: z.number().int().describe("How many different products are on the order."),
				total: z.number().describe("The whole order's value. No currency is recorded."),
			}),
		)
		.describe("This page's orders. matchingOrders says how many there are in all."),
	nextCursor: z.string().nullable().describe("Pass this as cursor for the next page. Null means this is the last page."),
	matchingOrders: z.number().int().describe("Orders that match the filters, on all pages."),
	matchingTotal: z.number().describe("The value of all those orders."),
});
export type OrderList = z.infer<typeof orderListSchema>;

/** get_sales_summary, shown by the sales chart. Its rows depend on groupBy, and a row's own fields say which kind it is. */
export const salesSummarySchema = z.object({
	groupBy: z.enum(["month", "product", "customer"]),
	rows: z
		.array(
			z.union([
				z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe("YYYY-MM"), orders: z.number().int(), revenue: z.number() }),
				z.object({ product: z.string(), category: z.string(), units_sold: z.number().int(), revenue: z.number() }),
				z.object({ customer: z.string(), city: z.string(), orders: z.number().int(), revenue: z.number() }),
			]),
		)
		.describe("One row per group. A month without orders has no row. Money has no currency recorded."),
	totalOrders: z.number().int().describe("All orders in the period, including any behind rows not shown."),
	totalRevenue: z.number().describe("All revenue in the period, including any behind rows not shown."),
	revenueNotShown: z.number().describe("The part of totalRevenue that belongs to groups left out by limit. 0 when every group is shown."),
	truncated: z.boolean().describe("True when there are more groups than the limit."),
	firstOrderDate: z.string().nullable().describe("The company's first order date, whatever period was asked for. Null means it has no orders."),
	lastOrderDate: z.string().nullable().describe("The company's latest order date, whatever period was asked for."),
});
export type SalesSummary = z.infer<typeof salesSummarySchema>;

/** open_order_form, shown by the order form. */
export const orderFormSchema = z.object({
	requestId: z.string().describe("The ID of the one order this form can make. create_order saves it once, however often it is sent."),
	customers: z.array(
		z.object({
			name: z.string(),
			city: z.string(),
			email: z.string().nullable().describe("Only for customers who share their name. Then send this to create_order, not the name."),
		}),
	),
	products: z.array(z.object({ name: z.string(), price: z.number().describe("Today's catalog price. No currency is recorded.") })),
	customersNotListed: z.number().int().describe("How many more customers there are."),
	productsNotListed: z.number().int().describe("How many more products there are."),
	filledIn: z
		.object({
			customer: z.string().nullable().describe("The customer, as create_order takes it."),
			items: z.array(z.object({ product: z.string().nullable(), quantity: z.number().int().nullable() })),
			orderDate: z.string().nullable(),
		})
		.describe("What the form starts with. Null is for the user to fill in."),
	notFound: z.array(z.string()).describe("Names you passed that fit nothing, or more than one thing. The user has to choose."),
});
export type OrderForm = z.infer<typeof orderFormSchema>;

/** create_order, called by the order form as well as by the model. */
export const createdOrderSchema = z.object({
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
export type CreatedOrder = z.infer<typeof createdOrderSchema>;

/**
 * How create_order begins when it is certain that nothing was saved. After any
 * other failure the order may be there, and the form has to say so.
 */
export const NOT_CREATED = "No order was created.";
