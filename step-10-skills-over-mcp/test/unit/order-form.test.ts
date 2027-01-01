import type { App } from "@modelcontextprotocol/ext-apps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plain, theOne } from "../../src/db/order-form.ts";
import type { OrderForm } from "../../src/tools/results.ts";
import { orderDays } from "../../src/tools/shared.ts";
import { type Draft, lineTotal, mayAddLine, problemWith, startDraft, today, toNewForm, toOrder } from "../../widgets/order-form/draft.ts";
import { newForm, readOutcome, saveOrder } from "../../widgets/order-form/save.ts";

// The order form's rules, and how it calls create_order through the app around
// it. Here the app is a stand-in. test/order-form.test.ts has the real tools.

const form: OrderForm = {
	requestId: "form-1-request",
	customers: [
		{ name: "Al-Noor Traders", city: "Islamabad", email: null },
		{ name: "Twin Store", city: "Hub", email: "two@twin.example" },
	],
	products: [
		{ name: "Drill", price: 1000 },
		{ name: "Saw", price: 499.5 },
	],
	customersNotListed: 0,
	productsNotListed: 0,
	filledIn: { customer: null, items: [], orderDate: null },
	notFound: [],
};
const NOON = new Date("2026-12-30T12:00:00Z");
const draft = (more: Partial<Draft> = {}): Draft => ({ customer: "Al-Noor Traders", date: "2026-12-30", lines: [{ id: 0, product: "Drill", quantity: "2" }], ...more });
const line = (product: string, quantity: string, id = 1) => ({ id, product, quantity });

const saved = { created: true, order: { orderNo: "SO-2026-0126", orderDate: "2026-12-30", customer: "Al-Noor Traders", city: "Islamabad", items: [], total: 2000 } };
const answer = (text: string, more: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text }], ...more });

describe("the form as it opens", () => {
	it("has today, one of something, and nobody chosen", () => {
		expect(startDraft(form, NOON)).toEqual({ customer: "", date: today(NOON), lines: [{ id: 0, product: "", quantity: "1" }] });
	});

	it("starts with what the user already said", () => {
		const filledIn = { customer: "two@twin.example", items: [{ product: "Saw", quantity: 4 }, { product: null, quantity: 7 }], orderDate: "2026-12-01" };
		expect(startDraft({ ...form, filledIn }, NOON)).toEqual({
			customer: "two@twin.example",
			date: "2026-12-01",
			lines: [line("Saw", "4", 0), line("", "7", 1)],
		});
	});

	it("has the user's own day, not London's", () => {
		const late = new Date("2026-12-30T20:00:00Z");
		vi.spyOn(late, "getTimezoneOffset").mockReturnValue(-300); // Karachi, where it is one in the morning.
		expect(today(late)).toBe("2026-12-31");
	});
});

describe("the form before it is sent", () => {
	it.each<[string, Partial<Draft>]>([
		["Choose a customer.", { customer: "" }],
		["Choose an order date that is not in the future.", { date: "" }],
		["Choose an order date that is not in the future.", { date: "2999-01-01" }],
		["Choose a product.", { lines: [line("", "1")] }],
		["The quantity must be a whole number from 1 to 100000.", { lines: [line("Drill", "")] }],
		["The quantity on line 2 must be a whole number from 1 to 100000.", { lines: [line("Drill", "1"), line("Saw", "1.5", 2)] }],
		["Drill is on the order twice. Keep one line and add the quantities together.", { lines: [line("Drill", "1"), line("Drill", "2", 2)] }],
	])("says: %s", (words, wrong) => {
		expect(problemWith(draft(wrong))).toBe(words);
	});

	it("accepts everything create_order does", () => {
		const { earliest, latest } = orderDays();
		for (const date of [earliest, latest]) expect(problemWith(draft({ date }))).toBeUndefined();
		for (const quantity of ["1", "100000", " 7 "]) expect(problemWith(draft({ lines: [line("Saw", quantity)] })), quantity).toBeUndefined();
		for (const quantity of ["0", "-1", "100001", "1.5", "two", "NaN", "Infinity"]) expect(problemWith(draft({ lines: [line("Saw", quantity)] })), quantity).toBeDefined();
	});

	it("adds up complete lines only, and offers no more lines than products", () => {
		expect(lineTotal(line("Saw", "3"), form)).toBe(1498.5);
		for (const incomplete of [line("", "3"), line("Saw", ""), line("Gone", "3")]) expect(lineTotal(incomplete, form)).toBeUndefined();
		expect(mayAddLine(draft(), form)).toBe(true);
		expect(mayAddLine(draft({ lines: [line("Drill", "1"), line("Saw", "1", 2)] }), form)).toBe(false);
	});

	it("starts a new form with what is complete in this one", () => {
		expect(toNewForm(draft({ lines: [line("Drill", "2"), line("Saw", "x", 2), line("", "4", 3)] }))).toEqual({
			customer: "Al-Noor Traders",
			items: [{ product: "Drill", quantity: 2 }, { product: "Saw" }],
			orderDate: "2026-12-30",
		});
		expect(toNewForm(draft({ customer: "", date: "", lines: [line("", "1")] }))).toEqual({ items: [] });
	});
});

describe("the form calling create_order through the app", () => {
	afterEach(() => vi.restoreAllMocks());
	const appThat = (callServerTool: unknown) => ({ callServerTool }) as App;
	const order = toOrder(draft(), form.requestId);

	it("sends the order and the form's requestId, and nothing about prices", async () => {
		const call = vi.fn().mockResolvedValue(answer("Created order SO-2026-0126.", { structuredContent: saved }));
		expect(await saveOrder(appThat(call), order)).toEqual({ state: "saved", saved });
		expect(call.mock.calls[0]?.[0]).toEqual({
			name: "create_order",
			arguments: { customer: "Al-Noor Traders", items: [{ product: "Drill", quantity: 2 }], orderDate: "2026-12-30", requestId: "form-1-request" },
		});
	});

	it("knows a refusal, where nothing was saved, and passes on the reason", () => {
		expect(readOutcome(answer('No order was created. No product is called "Drill".', { isError: true }))).toEqual({ state: "refused", reason: 'No product is called "Drill".' });
	});

	it("never says that nothing was saved when it can't know", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const unclear = { state: "unknown" };
		expect(readOutcome(answer("The tool could not reach the database. The order may or may not have been saved.", { isError: true }))).toEqual(unclear);
		expect(readOutcome({ isError: true, content: [] })).toEqual(unclear);
		expect(readOutcome(answer("Created order SO-2026-0126."))).toEqual(unclear);
		expect(await saveOrder(appThat(vi.fn().mockRejectedValue(new Error("Request timed out"))), order)).toEqual(unclear);
	});

	it("gets another form the same way, or none", async () => {
		const call = vi.fn().mockResolvedValue(answer("The form.", { structuredContent: form }));
		expect(await newForm(appThat(call), { items: [] })).toEqual(form);
		expect(call.mock.calls[0]?.[0]).toEqual({ name: "open_order_form", arguments: { items: [] } });
		expect(await newForm(appThat(vi.fn().mockRejectedValue(new Error("Not allowed"))), { items: [] })).toBeUndefined();
	});
});

describe("theOne: which customer or product the user means", () => {
	const rows = [
		{ name: "Drill", email: "drill@a.example" },
		{ name: "DRILL", email: "drill@b.example" },
		{ name: "Drill Bits" },
		{ name: "Twin Store", email: "one@twin.example" },
		{ name: "Twin Store", email: "two@twin.example" },
		{ name: "Steel Shelf" },
		{ name: "Al-Noor Traders", city: "Lahore", email: "alnoor@a.example" },
		{ name: "Pin Shop", city: "Hub", email: "one@pin.example" },
		{ name: "Pin Shop", city: "Dera Ghazi Khan", email: "two@pin.example" },
	];

	it("takes an exact name first, then any capitals or an email, then a part of only one name", () => {
		expect(theOne(rows, "Drill")).toBe(rows[0]);
		expect(theOne(rows, "drill bits")).toBe(rows[2]);
		expect(theOne(rows, "TWO@twin.example")).toBe(rows[4]);
		expect(theOne(rows, "shelf")).toBe(rows[5]);
	});

	// In the live test the form opened with no customer, and the model spoke of "… (Karachi)".
	it.each(["Al-Noor Traders (Lahore)", "Al-Noor Traders, Lahore", "al-noor traders lahore", "Al-Noor, Lahore", "Al Noor Traders", "Al‑Noor  Traders.", '"Al-Noor Traders"'])("knows Al-Noor Traders as %s", (asked) => {
		expect(theOne(rows, asked)).toBe(rows[6]);
	});

	it("tells two customers with one name apart by their city", () => {
		expect(theOne(rows, "Pin Shop (Hub)")).toBe(rows[7]);
		expect(theOne(rows, "pin shop, dera ghazi khan")).toBe(rows[8]);
	});

	it("never guesses between two, from a city alone, or against the city", () => {
		for (const asked of ["drill", "Twin Store", "twin", "s", "nothing like it", "Pin Shop", "Lahore", "Al-Noor Traders (Hub)", "Pin Shop, Lahore", "-", "()"]) expect(theOne(rows, asked), asked).toBeNull();
	});

	it("keeps the letters of every language", () => {
		expect(plain("  النور ٹریڈرز (لاہور) ")).toBe("النور ٹریڈرز لاہور");
		expect(plain("Café 7 – Ünal")).toBe("café 7 ünal");
	});
});
