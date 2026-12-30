import { describe, expect, it } from "vitest";
import { POLICY_LIMITS, PolicyFormatError, splitPolicy } from "../../src/search/policy-text.ts";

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
		expect(splitPolicy("# Payment\n1. We take\n1.5% off, or\n30 days.").rules).toEqual([{ line: 2, content: "1. We take 1.5% off, or 30 days." }]);
	});

	it.each([
		["words before the first rule", "# Returns\nThese apply to everyone.\n1. One.", "Line 2 isn't part of a numbered rule"],
		["a heading between rules", "1. One.\n## Opened goods\n2. Two.", "Line 2 isn't part of a numbered rule"],
		["a second title", "# A\n# B\n1. One.", "Line 2 isn't part of a numbered rule"],
		["no rules", "# Returns\n", "There are no numbered rules"],
		["no text", "", "There are no numbered rules"],
		["no title", "1. One.\n2. Two.", "There is no title"],
	])("refuses %s, so nothing is left out unnoticed", (_what, text, message) => {
		expect(() => splitPolicy(text)).toThrow(PolicyFormatError);
		expect(() => splitPolicy(text)).toThrow(message);
	});

	/** A policy with this many rules, each exactly this long. */
	const policy = (rules: number, length: number) => ["# Long", ...Array.from({ length: rules }, (_, i) => `${i + 1}. `.padEnd(length, "x"))].join("\n");

	it("accepts a document exactly at each limit", () => {
		expect(POLICY_LIMITS).toEqual({ characters: 20_000, rules: 100, ruleCharacters: 1_000, titleCharacters: 100 });
		expect(splitPolicy(policy(100, 190)).rules).toHaveLength(100);
		expect(splitPolicy(policy(1, 1_000)).rules[0]?.content).toHaveLength(1_000);
		expect(splitPolicy(policy(3, 100).padEnd(20_000, "\n")).rules).toHaveLength(3);
		expect(splitPolicy(`# ${"x".repeat(100)}\n1. One.`).title).toHaveLength(100);
	});

	it.each([
		["20,001 characters", policy(3, 100).padEnd(20_001, "\n"), "This document is too large: it has 20001 characters, and the most is 20000. Save it as several documents"],
		["101 rules", policy(101, 100), "This document is too large: it has 101 rules, and the most is 100. Save it as several documents"],
		["a rule of 1,001 characters", `${policy(2, 50)}\n${"3. ".padEnd(1_001, "x")}`, "The rule on line 4 is too long: it has 1001 characters, and the most is 1000."],
		// Its own line is short. What counts is the passage it becomes.
		["a rule that is too long together with its exceptions", `${policy(1, 600)}\n  ${"y".repeat(500)}`, "The rule on line 2 is too long: it has 1101 characters"],
		["a title of 101 characters", `# ${"x".repeat(101)}\n1. One.`, "The title is too long: it has 101 characters, and the most is 100."],
	])("refuses %s, and says how much is too much", (_what, text, message) => {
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
