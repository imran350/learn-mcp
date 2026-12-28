import { describe, expect, it } from "vitest";
import { PolicyFormatError, splitPolicy } from "../../src/search/policy-text.ts";

describe("splitting a policy into passages", () => {
	it("makes one passage per numbered rule, with the line it starts on", () => {
		const text = "# Returns\n\n1. Unopened goods can come back.\n2. Opened goods can come back,\n   but not cleaning products:\n   1. liquids\n   2. cloths\n\n3. We collect for free.\n";
		expect(splitPolicy(text)).toEqual({
			title: "Returns",
			rules: [
				{ line: 3, content: "1. Unopened goods can come back." },
				// The exception stays in its rule, so a search can't find one without the other.
				{ line: 4, content: "2. Opened goods can come back, but not cleaning products: 1. liquids 2. cloths" },
				{ line: 9, content: "3. We collect for free." },
			],
		});
	});

	it("counts the same lines in a file saved on Windows", () => {
		const text = "# A\n\n1. One.\n2. Two.\n";
		expect(splitPolicy(text.replaceAll("\n", "\r\n"))).toEqual(splitPolicy(text));
	});

	it("doesn't take a number in the middle of a rule for a new one", () => {
		expect(splitPolicy("1. We take\n1.5% off, or\n30 days.").rules).toEqual([{ line: 1, content: "1. We take 1.5% off, or 30 days." }]);
	});

	it.each([
		["words before the first rule", "# Returns\nThese apply to everyone.\n1. One.", "Line 2 isn't part of a numbered rule"],
		["a heading between rules", "1. One.\n## Opened goods\n2. Two.", "Line 2 isn't part of a numbered rule"],
		["a second title", "# A\n# B\n1. One.", "Line 2 isn't part of a numbered rule"],
		["no rules", "# Returns\n", "There are no numbered rules"],
		["no text", "", "There are no numbered rules"],
	])("refuses %s, so nothing is left out unnoticed", (_what, text, message) => {
		expect(() => splitPolicy(text)).toThrow(PolicyFormatError);
		expect(() => splitPolicy(text)).toThrow(message);
	});
});

describe("the policies of the two companies", () => {
	const files = import.meta.glob<string>("../../policies/*/*.md", { query: "?raw", import: "default", eager: true });
	const policies = Object.entries(files).map(([path, text]) => ({ name: path.split("/").slice(-2).join("/"), ...splitPolicy(text) }));
	const rule = (name: string, line: number) => policies.find((p) => p.name === name)?.rules.find((r) => r.line === line)?.content;

	it("are three documents each, with a title and four rules", () => {
		expect(policies.map((p) => p.name).sort()).toEqual(
			["company-a", "company-b"].flatMap((set) => ["credit-terms", "discounts", "returns"].map((id) => `${set}/${id}.md`)),
		);
		for (const p of policies) expect(p, p.name).toMatchObject({ title: expect.any(String), rules: { length: 4 } });
	});

	it("give the same question a different answer: company B's discount limit is lower", () => {
		expect(rule("company-a/discounts.md", 3)).toContain("up to 15% off");
		expect(rule("company-b/discounts.md", 3)).toContain("up to 10% off");
	});
});
