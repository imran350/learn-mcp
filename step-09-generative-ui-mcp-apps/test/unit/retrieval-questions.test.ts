import { describe, expect, it } from "vitest";
import { type Answer, baselineSchema, checkQuestions, dropsBelow, goodThresholds, type PolicySets, productCodesSchema, questionSetSchema, scoreOf } from "../../db/measure-retrieval.ts";
import baselineFile from "../../evals/baseline.json" with { type: "json" };
import codeFile from "../../evals/product-codes.json" with { type: "json" };
import questionFile from "../../evals/retrieval.json" with { type: "json" };
import { TEST_MODEL, WORKERS_AI_MODEL } from "../../src/search/embeddings.ts";
import { splitPolicy } from "../../src/search/policy-text.ts";
import type { Passage } from "../../src/search/search.ts";

// The question set itself, and what makes the evaluation fail. The evaluation
// needs a database; this doesn't.

const questions = questionSetSchema.parse(questionFile);
const files = import.meta.glob<string>("../../policies/*/*.md", { query: "?raw", import: "default", eager: true });

const policiesOf = (company: string) =>
	Object.entries(files)
		.filter(([path]) => path.includes(`/${company}/`))
		.map(([path, text]) => ({ documentId: path.split("/").at(-1)?.replace(".md", "") ?? "", ...splitPolicy(text) }));
const policies: PolicySets = { "company-a": policiesOf("company-a"), "company-b": policiesOf("company-b") };

const passage = (line: number, similarity: number): Passage => ({ document: "discounts", title: "Discounts", line, text: "A rule.", similarity });
const answer = (expected: number | "abstain", right: boolean, nearest: Passage[]): Answer => ({
	company: "company-a",
	question: "?",
	expect: expected === "abstain" ? "abstain" : { document: "discounts", line: expected },
	right,
	rank: undefined,
	passages: [],
	nearest,
});

describe("the question set", () => {
	it("has six different questions per company: five that a rule answers and one that none does", () => {
		for (const company of ["company-a", "company-b"]) {
			const own = questions.filter((q) => q.company === company);
			expect(new Set(own.map((q) => q.question)).size).toBe(6);
			expect(own.filter((q) => q.expect === "abstain")).toHaveLength(1);
		}
		expect(questions).toHaveLength(12);
	});

	it("expects only rules that are in that company's policies", () => {
		expect(() => checkQuestions(questions, policies)).not.toThrow();
		const wrong = { company: "company-a" as const, question: "?", expect: { document: "discounts", line: 2 } };
		expect(() => checkQuestions([wrong], policies)).toThrow("company-a has no rule there");
	});

	it("must be passed whole, with both models", () => {
		const all = { found: 10, abstained: 2, codes: productCodesSchema.parse(codeFile).length };
		expect(all.codes).toBe(3);
		expect(baselineSchema.parse(baselineFile)).toEqual({ [WORKERS_AI_MODEL]: all, [TEST_MODEL]: all });
	});
});

describe("the evaluation", () => {
	it("counts the numbers apart", () => {
		const answers = [answer(3, true, []), answer(4, false, []), answer("abstain", true, []), answer("abstain", false, [])];
		const codes = (["code", "meaning", undefined] as const).map((foundBy) => ({ need: "?", expect: "Drill 5L", foundBy }));
		expect(scoreOf({ answers, codes })).toEqual({ found: 1, abstained: 1, codes: 2 });
	});

	it("fails when any number drops, and for a model with no baseline", () => {
		const least = { found: 10, abstained: 2, codes: 3 };
		expect(dropsBelow(least, least, "m")).toEqual([]);
		expect(dropsBelow(least, { ...least, found: 9 }, "m")).toEqual(["found in the top three fell to 9 (the baseline is 10)"]);
		// More found doesn't make up for it: that is what a threshold that is too low does.
		expect(dropsBelow({ ...least, found: 9 }, { ...least, abstained: 1 }, "m")).toEqual(["abstained when it should fell to 1 (the baseline is 2)"]);
		expect(dropsBelow(least, { ...least, codes: 1 }, "m")).toEqual(["found by product code fell to 1 (the baseline is 3)"]);
		expect(dropsBelow(undefined, least, "m")).toEqual(["evals/baseline.json has no numbers for m"]);
	});

	it("says which thresholds would get every question right", () => {
		const good = [answer(3, true, [passage(3, 0.7)]), answer(4, true, [passage(3, 0.8), passage(4, 0.6)]), answer("abstain", true, [passage(3, 0.5)])];
		expect(goodThresholds(good)).toEqual({ above: 0.5, upTo: 0.6 });
		// A right rule that isn't among the three nearest: no threshold can bring it back.
		expect(goodThresholds([...good, answer(6, false, [passage(3, 0.9)])])).toEqual({ above: 0.5, upTo: -1 });
	});
});
