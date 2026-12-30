import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MAX_PAGE_BYTES, pageProblems } from "../../scripts/widget-page.ts";
import { WIDGETS } from "../../src/widgets/names.ts";
import { PAGE_HTML, pageUri } from "../../src/widgets/pages.ts";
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
