import { describe, expect, it } from "vitest";
import { salesSummarySchema } from "../../src/tools/results.ts";
import { everyMonth, namedEvery, scale, thickness } from "../../widgets/sales-chart/months.ts";
import { formats } from "../../widgets/shared/format.ts";

// The sales chart's arithmetic. How it looks is checked on the test page.

describe("the months of the chart", () => {
	it("include the ones without orders, also over a new year", () => {
		const found = [
			{ month: "2025-11", orders: 2, revenue: 300 },
			{ month: "2026-02", orders: 1, revenue: 50 },
		];
		expect(everyMonth(found)).toEqual([
			{ month: "2025-11", orders: 2, revenue: 300 },
			{ month: "2025-12", orders: 0, revenue: 0 },
			{ month: "2026-01", orders: 0, revenue: 0 },
			{ month: "2026-02", orders: 1, revenue: 50 },
		]);
	});

	it("are none for none, and one for one", () => {
		expect(everyMonth([])).toEqual([]);
		expect(everyMonth([{ month: "2026-12", orders: 1, revenue: 5 }])).toHaveLength(1);
	});
});

describe("the scale", () => {
	it.each([
		[412_300, [0, 200_000, 400_000, 600_000]],
		[300, [0, 100, 200, 300]],
		[7, [0, 2.5, 5, 7.5]],
		[0, [0]],
	])("for %s is %j", (highest, ticks) => {
		expect(scale(highest)).toEqual(ticks);
	});

	it("starts at 0, reaches the highest value and stays short, whatever that is", () => {
		for (let highest = 0.01; highest < 1e12; highest *= 1.37) {
			const ticks = scale(highest);
			expect(ticks[0]).toBe(0);
			expect(ticks.at(-1)).toBeGreaterThanOrEqual(highest);
			expect(ticks.length, String(highest)).toBeLessThanOrEqual(5);
		}
	});
});

describe("the columns", () => {
	it("keep a gap and never get thicker than 24 pixels, however many there are", () => {
		for (const space of [3, 4.6, 11, 40, 300]) {
			expect(space - thickness(space)).toBeGreaterThanOrEqual(2);
			expect(thickness(space)).toBeLessThanOrEqual(24);
			expect(thickness(space)).toBeGreaterThan(0);
			// The names of the months are about 30 pixels wide.
			expect(namedEvery(space) * space).toBeGreaterThanOrEqual(36);
		}
	});

	it("have names that don't depend on where the user is", () => {
		expect(formats("en-GB").month("2026-12")).toBe("Dec 2026");
		expect(formats("en-GB").monthOnly("2026-01")).toBe("Jan");
		expect(formats("en-US").short(600_000)).toBe("600K");
	});
});

describe("the summary's schema", () => {
	const row = (one: Record<string, unknown>) => salesSummarySchema.shape.rows.safeParse([one]);

	it("knows the three kinds of rows by their own fields", () => {
		expect(row({ month: "2026-03", orders: 1, revenue: 2300 }).success).toBe(true);
		expect(row({ product: "Drill", category: "Tools", units_sold: 3, revenue: 2800 }).success).toBe(true);
		expect(row({ customer: "Shop", city: "Quetta", orders: 1, revenue: 2300 }).success).toBe(true);
	});

	it("refuses anything else, so the page never draws a broken chart", () => {
		for (const wrong of [{ month: "2026-13", orders: 1, revenue: 1 }, { month: "March", orders: 1, revenue: 1 }, { product: "Drill", revenue: 1 }, { month: "2026-03", orders: 1, revenue: null }]) {
			expect(row(wrong).success, JSON.stringify(wrong)).toBe(false);
		}
	});
});
