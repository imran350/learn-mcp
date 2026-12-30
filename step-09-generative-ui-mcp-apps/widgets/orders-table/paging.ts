import type { OrderList } from "../../src/tools/results.ts";
import { asTable, ONLY_PART } from "../../src/tools/shared.ts";

/** Rows on screen at once: few enough to fit in a chat without a second scrollbar. */
export const ROWS = 10;
/** Orders to ask list_orders for when the loaded ones run out. Two screens' worth keeps each answer small. */
export const FETCH = 20;

/** One past the last row on screen. */
export const endOf = (start: number, loaded: number): number => Math.min(start + ROWS, loaded);

/** Which rows these are, such as "11–20 of 27". */
export function position(start: number, end: number, matching: number, fromCursor: boolean): string {
	// A list that began at a cursor can't tell how many orders came before it, so it gives no place.
	if (fromCursor) return `${end - start} of ${matching} orders`;
	return `${start + 1}–${end} of ${matching}`;
}

/**
 * What the model hears after the user pages, so that "what about the third one?"
 * works. It says that these are only some of the orders, because a model that takes
 * them for the whole list answers "only Al-Noor's" from the ten rows on screen.
 */
export function onScreen(orders: OrderList["orders"], start: number, matching: number): string {
	const rows = orders.slice(start, endOf(start, orders.length));
	return `The user now sees ${rows.length} of ${matching} matching orders in the table:\n${asTable(rows)}\n${ONLY_PART}`;
}
