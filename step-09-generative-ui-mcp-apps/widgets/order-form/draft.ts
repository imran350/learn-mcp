import type { OrderForm } from "../../src/tools/results.ts";
import { MOST_ITEMS, MOST_UNITS, orderDays } from "../../src/tools/shared.ts";

/** What is in the form now. Empty text means not filled in yet. */
export interface Draft {
	customer: string;
	/** YYYY-MM-DD, as a date field gives it. */
	date: string;
	lines: Line[];
}
export interface Line {
	/** Only tells the lines apart on screen. */
	id: number;
	product: string;
	/** As typed. It becomes a number when the order is sent. */
	quantity: string;
}

/** Today where the user is, as YYYY-MM-DD. */
export function today(now = new Date()): string {
	return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** The form as it opens: what the user already said in the chat, and room for the rest. */
export function startDraft({ filledIn }: OrderForm, now?: Date): Draft {
	const items = filledIn.items.length > 0 ? filledIn.items : [{ product: null, quantity: null }];
	return {
		customer: filledIn.customer ?? "",
		date: filledIn.orderDate ?? today(now),
		lines: items.map(({ product, quantity }, id) => ({ id, product: product ?? "", quantity: String(quantity ?? 1) })),
	};
}

const units = (line: Line): number => Number(line.quantity.trim() || "0");
const goodUnits = (line: Line): boolean => Number.isInteger(units(line)) && units(line) >= 1 && units(line) <= MOST_UNITS;

/**
 * What still has to be put right, in words for the user, or undefined when the
 * order can go. create_order checks all of it again: this is only for the user's
 * convenience, because anyone can send that tool anything.
 */
export function problemWith({ customer, date, lines }: Draft): string | undefined {
	const { earliest, latest } = orderDays();
	if (!customer) return "Choose a customer.";
	if (!date || date < earliest || date > latest) return "Choose an order date that is not in the future.";
	for (const [i, line] of lines.entries()) {
		const where = lines.length > 1 ? ` on line ${i + 1}` : "";
		if (!line.product) return `Choose a product${where}.`;
		if (!goodUnits(line)) return `The quantity${where} must be a whole number from 1 to ${MOST_UNITS}.`;
		if (lines.findIndex((other) => other.product === line.product) < i) return `${line.product} is on the order twice. Keep one line and add the quantities together.`;
	}
	return undefined;
}

export const mayAddLine = ({ lines }: Draft, form: OrderForm): boolean => lines.length < Math.min(MOST_ITEMS, form.products.length);

/** What a line comes to, or undefined while it isn't complete. */
export function lineTotal(line: Line, form: OrderForm): number | undefined {
	const price = form.products.find((product) => product.name === line.product)?.price;
	return price === undefined || !goodUnits(line) ? undefined : price * units(line);
}

/** The arguments for create_order. */
export const toOrder = ({ customer, date, lines }: Draft, requestId: string) => ({
	customer,
	items: lines.map((line) => ({ product: line.product, quantity: units(line) })),
	orderDate: date,
	requestId,
});

/** The arguments for open_order_form, to get a new form that starts with what is in this one. */
export const toNewForm = ({ customer, date, lines }: Draft) => ({
	...(customer ? { customer } : {}),
	items: lines.flatMap((line) => (line.product ? [{ product: line.product, ...(goodUnits(line) ? { quantity: units(line) } : {}) }] : [])),
	...(date ? { orderDate: date } : {}),
});
