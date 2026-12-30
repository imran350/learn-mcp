import type { CallToolResult } from "@modelcontextprotocol/server";
import type { WidgetName } from "../../src/widgets/names.ts";

/** Made-up results for the test page. No real company's data. */
export interface Sample {
	/** What the model asked the tool for. */
	input: Record<string, unknown>;
	empty: CallToolResult;
	full: CallToolResult;
	/** What the tool was asked for when the model itself went to a later page. */
	laterInput: Record<string, unknown>;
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

export const SAMPLES: Record<WidgetName, Sample> = {
	"orders-table": {
		input: { from: "2026-10-01" },
		laterInput: { cursor: "sample-page-1" },
		empty: result({ orders: [], nextCursor: null, matchingOrders: 0, matchingTotal: 0 }),
		full: result({ orders: orders(20, 45), nextCursor: "sample-page-2", matchingOrders: 27, matchingTotal: 45_678.9 }),
		onCall: () => result({ orders: orders(7, 25), nextCursor: null, matchingOrders: 27, matchingTotal: 45_678.9 }),
	},
};
