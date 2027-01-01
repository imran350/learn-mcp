import type { CallToolResult } from "@modelcontextprotocol/server";
import type { WidgetName } from "../../src/widgets/names.ts";

/** Made-up results for the test page. No real company's data. */
export interface Sample {
	/** What the model asked the tool for. */
	input: Record<string, unknown>;
	empty: CallToolResult;
	full: CallToolResult;
	/** Only for a tool with pages: what it was asked for when the model itself went to a later one. */
	laterInput?: Record<string, unknown>;
	/** Other results worth a look, by the name to choose them by. */
	more?: Record<string, { input: Record<string, unknown>; result: CallToolResult }>;
	/** The answer when the page itself calls a tool. */
	onCall: (name: string, args: Record<string, unknown>) => CallToolResult;
}

const result = (structuredContent: Record<string, unknown>): CallToolResult => ({
	content: [{ type: "text", text: "The same answer as text, for the model." }],
	structuredContent,
});

const CUSTOMERS = [
	["Al-Noor Traders", "Lahore"],
	["Blue Harbour Café", "Karachi"],
	// Names are typed by people. This one must show up as text, and run nothing.
	["<img src=x onerror=alert(1)>", "Multan"],
	["A distributor whose registered company name is far too long for one narrow column", "Islamabad"],
] as const;

const orders = (count: number, newest: number) =>
	Array.from({ length: count }, (_, i) => {
		// Counted from the first sample order, so a later page carries on where the one before stopped.
		const place = 45 - newest + i;
		const [customer, city] = CUSTOMERS[place % CUSTOMERS.length] ?? CUSTOMERS[0];
		return {
			orderNo: `SO-2026-${String(newest - i).padStart(4, "0")}`,
			orderDate: new Date(Date.UTC(2026, 11, 28 - place)).toISOString().slice(0, 10),
			customer,
			city,
			lines: (place % 4) + 1,
			total: Math.round((place + 1) * 12_345.678) / 100,
		};
	});

const months = (first: number, count: number, gap?: number) =>
	Array.from({ length: count }, (_, i) => i)
		.filter((i) => i !== gap)
		.map((i) => ({
			month: new Date(Date.UTC(2025, first + i, 1)).toISOString().slice(0, 7),
			orders: 3 + ((i * 7) % 12),
			revenue: 60_000 + ((i * 7919) % 41) * 9_137.25,
		}));

const summary = (groupBy: string, rows: { revenue: number }[], more: Record<string, unknown> = {}) =>
	result({
		groupBy,
		rows,
		totalOrders: 128,
		totalRevenue: rows.reduce((sum, row) => sum + row.revenue, 0),
		revenueNotShown: 0,
		truncated: false,
		firstOrderDate: "2025-01-04",
		lastOrderDate: "2026-12-28",
		...more,
	});

const PRODUCTS = [
	["Steel Shelf Unit", "Storage", 8_500],
	["Bubble Wrap Roll 50m", "Packing", 1_250.5],
	["Barcode Scanner with a stand, a spare battery and a cable that is three metres long", "Office", 14_999],
	["Lamp that is no longer sold", "Office", 700],
] as const;

const orderForm = (filledIn: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
	result({
		requestId: crypto.randomUUID(),
		customers: [
			...CUSTOMERS.map(([name, city]) => ({ name, city, email: null })),
			...["one", "two"].map((who) => ({ name: "Twin Store", city: "Hub", email: `${who}@twin.example` })),
		],
		products: PRODUCTS.map(([name, , price]) => ({ name, price })),
		customersNotListed: 0,
		productsNotListed: 0,
		filledIn: { customer: null, items: [], orderDate: null, ...filledIn },
		notFound: [],
		...more,
	});

/** A create_order that remembers, so that sending a form twice shows what a real one does. */
const saved = new Map<string, { asked: string; order: { orderNo: string } }>();
function createOrder(args: Record<string, unknown>): CallToolResult {
	const refuse = (why: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: `No order was created. ${why}` }] });
	const { requestId, customer, items, orderDate } = args as { requestId: string; customer: string; items: { product: string; quantity: number }[]; orderDate: string };
	const earlier = saved.get(requestId);
	if (earlier && earlier.asked !== JSON.stringify(args)) {
		return refuse(`This request already made order ${earlier.order.orderNo}, with different details. That order is unchanged. Another order needs a new requestId.`);
	}
	if (earlier) return result({ created: false, order: earlier.order });
	const gone = items.find((item) => item.product.includes("no longer sold"));
	if (gone) return refuse(`No product is called "${gone.product}". Similar names: Steel Shelf Unit.`);
	const lines = items.map(({ product, quantity }) => {
		const unitPrice = PRODUCTS.find(([name]) => name === product)?.[2] ?? 0;
		return { product, quantity, unitPrice, lineTotal: unitPrice * quantity };
	});
	const order = {
		orderNo: `SO-2026-${String(46 + saved.size).padStart(4, "0")}`,
		orderDate,
		customer,
		city: CUSTOMERS.find(([name]) => name === customer)?.[1] ?? "Hub",
		items: lines,
		total: lines.reduce((sum, line) => sum + line.lineTotal, 0),
	};
	saved.set(requestId, { asked: JSON.stringify(args), order });
	return result({ created: true, order });
}

export const SAMPLES: Record<WidgetName, Sample> = {
	"order-form": {
		input: {},
		empty: orderForm({}, { customers: [] }),
		full: orderForm(),
		more: {
			// What the live server answers to "I want to record an order for Al-Noor Traders".
			"only the customer named": { input: { customer: "Al-Noor Traders" }, result: orderForm({ customer: "Al-Noor Traders" }) },
			"partly filled in": {
				input: { customer: "al-noor", items: [{ product: "steel shelf", quantity: 4 }, { product: "tape" }] },
				result: orderForm(
					{ customer: "Al-Noor Traders", items: [{ product: "Steel Shelf Unit", quantity: 4 }, { product: null, quantity: null }], orderDate: "2026-12-15" },
					{ notFound: ["tape"], customersNotListed: 12 },
				),
			},
		},
		onCall: (name, args) => {
			if (name === "create_order") return createOrder(args);
			const { customer = null, items = [], orderDate = null } = args;
			return orderForm({ customer, items: (items as { product: string; quantity?: number }[]).map((item) => ({ quantity: null, ...item })), orderDate });
		},
	},
	"orders-table": {
		input: { from: "2026-10-01" },
		laterInput: { cursor: "sample-page-1" },
		empty: result({ orders: [], nextCursor: null, matchingOrders: 0, matchingTotal: 0 }),
		full: result({ orders: orders(20, 45), nextCursor: "sample-page-2", matchingOrders: 27, matchingTotal: 45_678.9 }),
		onCall: () => result({ orders: orders(7, 25), nextCursor: null, matchingOrders: 27, matchingTotal: 45_678.9 }),
	},
	"sales-chart": {
		input: { groupBy: "month", from: "2025-01-01" },
		empty: summary("month", [], { totalOrders: 0 }),
		full: summary("month", months(0, 24, 5)),
		more: {
			"50 months, and more": { input: { groupBy: "month" }, result: summary("month", months(0, 50), { truncated: true, revenueNotShown: 81_250 }) },
			"one month": { input: { groupBy: "month", from: "2026-12-01", to: "2026-12-31" }, result: summary("month", months(23, 1)) },
			"by product": {
				input: { groupBy: "product" },
				result: summary("product", PRODUCTS.map(([product, category, price], i) => ({ product, category, units_sold: 1_240 - i * 400, revenue: price * (90 - i * 28) })).sort((a, b) => b.revenue - a.revenue)),
			},
			"by customer": {
				input: { groupBy: "customer", to: "2026-06-30" },
				result: summary("customer", CUSTOMERS.map(([customer, city], i) => ({ customer, city, orders: 31 - i * 10, revenue: 812_400.5 / (i + 1) ** 2 })), { truncated: true, revenueNotShown: 20_310.75 }),
			},
			"no orders at all": { input: { groupBy: "month" }, result: summary("month", [], { totalOrders: 0, firstOrderDate: null, lastOrderDate: null }) },
		},
		onCall: () => summary("month", []),
	},
};
