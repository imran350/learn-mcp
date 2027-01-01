import { z } from "zod";

/** The parts several tools have in common, so they behave the same way. */

/** Lower case, as Better Auth stores addresses, so the same person always matches. */
export const emailInput = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const fromInput = z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first order.");
export const toInput = z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave out to run to the latest order.");

/** The parts of an order, the same in create_order and in the form that prepares one. */
export const orderedProduct = z.string().trim().min(1).max(200);
export const MOST_UNITS = 100_000;
export const orderedQuantity = z.number().int().min(1).max(MOST_UNITS).describe("How many units, a whole number.");
export const MOST_ITEMS = 50;

/** The days an order may have. One day ahead of UTC, because somewhere it is already tomorrow. */
export const orderDays = (): { earliest: string; latest: string } => ({
	earliest: "2000-01-01",
	latest: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
});

/** What to tell the model when an order can't have this date, or undefined if it can. */
export function orderDateProblem(orderDate?: string): string | undefined {
	const { earliest, latest } = orderDays();
	if (orderDate === undefined || (orderDate >= earliest && orderDate <= latest)) return undefined;
	return `orderDate must be between ${earliest} and ${latest}. Nothing was saved. Check the date with the user.`;
}

/**
 * Said wherever the model sees some of the orders but not all: in list_orders'
 * answer, and by the table after the user pages through it. Without it a model may
 * pick one customer's orders out of these rows, and miss the ones that aren't here.
 */
export const ONLY_PART =
	"These are only part of the matching orders. For one customer's orders, or a product's or a period's, call list_orders with that filter instead of picking from these rows.";

/** A text to search by meaning. Short: a long one blurs several questions into one meaning. */
export const meaningInput = z.string().trim().min(1).max(500);
export const similarityOutput = z.number().describe("How close in meaning, up to 1. For comparing these results with each other: it isn't a chance of being right.");

/** What to tell the model when the period is back to front, or undefined if it's fine. */
export function periodProblem(from?: string, to?: string): string | undefined {
	return from && to && from > to ? `from (${from}) is after to (${to}). Swap them and call again.` : undefined;
}

/** Rows as a compact text table: far fewer tokens than JSON for the model to read. */
export function asTable(rows: Record<string, unknown>[]): string {
	const columns = Object.keys(rows[0] ?? {});
	return [columns, ...rows.map((row) => columns.map((c) => String(row[c] ?? "none")))].map((cells) => cells.join(" | ")).join("\n");
}
