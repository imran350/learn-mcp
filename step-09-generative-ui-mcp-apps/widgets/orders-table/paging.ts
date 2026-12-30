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
