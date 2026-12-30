import { z } from "zod";

/**
 * The results that a widget shows. The tool promises this shape, and the page
 * checks what it gets against the same schema, so the two can't drift apart.
 *
 * Only Zod is imported here: everything this file imports ends up in the page.
 */

export const orderListSchema = z.object({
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
export type OrderList = z.infer<typeof orderListSchema>;
