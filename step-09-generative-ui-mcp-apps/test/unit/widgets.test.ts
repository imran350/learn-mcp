import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MAX_PAGE_BYTES, pageProblems } from "../../scripts/widget-page.ts";
import { ONLY_PART } from "../../src/tools/shared.ts";
import { WIDGETS } from "../../src/widgets/names.ts";
import { PAGE_HTML, pageUri } from "../../src/widgets/pages.ts";
import { endOf, onScreen, position, ROWS } from "../../widgets/orders-table/paging.ts";
import { formats } from "../../widgets/shared/format.ts";
import { readResult } from "../../widgets/shared/read-result.ts";

// The built pages, exactly as the Worker holds them, and the rules they must meet.

const page = (head: string) => `<!doctype html><html><head>${head}</head><body></body></html>`;

describe("the built pages", () => {
	it.each(WIDGETS)("%s has everything inside one file", (name) => {
		expect(pageProblems(PAGE_HTML[name])).toEqual([]);
		// Its code really is in there, not only an empty shell.
		expect(PAGE_HTML[name].length).toBeGreaterThan(100_000);
	});

	it.each(WIDGETS)("%s has an address that changes when the page does", (name) => {
		expect(pageUri(name)).toMatch(new RegExp(`^ui://stockroom/${name}\\.[0-9a-f]{12}\\.html$`));
	});

	it.each(WIDGETS)("%s takes light or dark from the app, not from the computer", (name) => {
		expect(PAGE_HTML[name]).toContain("light-dark(");
	});

	it("are made for production, not for development", () => {
		// React's development build is far larger, and explains its warnings in words.
		for (const name of WIDGETS) expect(PAGE_HTML[name]).not.toContain("Each child in a list should have a unique");
	});
});

describe("pageProblems", () => {
	it("accepts code that only mentions an address", () => {
		expect(pageProblems(page(`<script>const docs = '<a href="https://react.dev">';</script><style>a{background:url(data:image/png;base64,AA)}</style>`))).toEqual([]);
	});

	it.each([
		["a script from elsewhere", '<script src="https://cdn.example/x.js"></script>'],
		["a file next to the page", '<script type="module" src="./assets/main.js"></script>'],
		["a style sheet", '<link rel="stylesheet" href="/style.css">'],
		["an image", "<img src=https://cdn.example/logo.png>"],
		["a font in its CSS", "<style>@font-face{src:url(https://cdn.example/font.woff2)}</style>"],
		["an @import in its CSS", '<style>@import "https://cdn.example/all.css";</style>'],
		["colours that follow the computer's theme", "<style>:root{--lightningcss-light:initial}</style>"],
	])("refuses %s", (_what, head) => {
		expect(pageProblems(page(head))).toHaveLength(1);
	});

	it("refuses a page that is too large, or isn't a page", () => {
		expect(pageProblems(page(`<script>${"x".repeat(MAX_PAGE_BYTES)}</script>`))).toEqual([expect.stringContaining("the most is")]);
		expect(pageProblems("<div>hello</div>")).toEqual([expect.stringContaining("doctype")]);
	});
});

describe("paging through the orders table", () => {
	it("walks over every loaded row once, whatever number the model asked for", () => {
		for (const loaded of [1, 5, 10, 15, 20, 47]) {
			const seen: number[] = [];
			for (let start = 0; start < loaded; start = endOf(start, loaded)) {
				for (let row = start; row < endOf(start, loaded); row++) seen.push(row);
				expect(endOf(start, loaded) - start).toBeLessThanOrEqual(ROWS);
			}
			expect(seen).toEqual(Array.from({ length: loaded }, (_, row) => row));
		}
	});

	it("says which rows these are, unless it can't know", () => {
		expect(position(0, 10, 27, false)).toBe("1–10 of 27");
		expect(position(20, 27, 27, false)).toBe("21–27 of 27");
		expect(position(0, 10, 27, true)).toBe("10 of 27 orders");
	});

	it("tells the model which rows are on screen, and that there are others", () => {
		const orders = Array.from({ length: 27 }, (_, i) => ({ orderNo: `SO-${i + 1}`, orderDate: "2026-08-27", customer: "Al-Noor Traders", city: "Islamabad", lines: 1, total: 100 }));
		const lines = (start: number) => onScreen(orders, start, 125).split("\n");
		const last = lines(20);
		expect(last[0]).toBe("The user now sees 7 of 125 matching orders in the table:");
		expect(last.slice(2, -1).map((row) => row.split(" | ")[0])).toEqual(["SO-21", "SO-22", "SO-23", "SO-24", "SO-25", "SO-26", "SO-27"]);
		expect(last[2]).toBe("SO-21 | 2026-08-27 | Al-Noor Traders | Islamabad | 1 | 100");
		expect(last.at(-1)).toBe(ONLY_PART);
		expect(lines(10)).toHaveLength(ROWS + 3);
	});
});

describe("formats", () => {
	it("writes amounts and days as the user's app does, and without a currency", () => {
		const [us, german] = [formats("en-US"), formats("de-DE")];
		expect(us.amount(2_902_350)).toBe("2,902,350.00");
		expect(german.amount(1234.5)).toBe("1.234,50");
		expect(us.day("2026-12-28")).toBe("Dec 28, 2026");
	});

	it("copes with a locale or a day it doesn't know", () => {
		for (const locale of [undefined, "", "not a locale", "xx-invalid-locale-name"]) expect(formats(locale).amount(5)).toMatch(/5/);
		expect(formats("en-US").day("soon")).toBe("soon");
		expect(formats("en-US").day("2026-13-45")).toBe("2026-13-45");
	});
});

describe("readResult", () => {
	afterEach(() => vi.restoreAllMocks());
	const schema = z.object({ total: z.number() });

	it("hands over data with the right shape", () => {
		expect(readResult(schema, { structuredContent: { total: 3 } })).toEqual({ state: "ready", data: { total: 3 } });
	});

	it("shows a failure for a tool's error, even when it also has data", () => {
		expect(readResult(schema, { isError: true, structuredContent: { total: 3 } })).toEqual({ state: "failed" });
	});

	it("shows a failure for a shape it doesn't know, and logs no values", () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(readResult(schema, { structuredContent: { total: "Al-Noor Traders" } })).toEqual({ state: "failed" });
		expect(readResult(schema, {})).toEqual({ state: "failed" });
		expect(logged).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(logged.mock.calls)).toContain("total");
		expect(JSON.stringify(logged.mock.calls)).not.toContain("Al-Noor");
	});
});
