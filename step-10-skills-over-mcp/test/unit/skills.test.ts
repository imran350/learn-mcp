import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { beforeAll, describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../../src/call-log.ts";
import { GROUPS, QUESTION_NAMES } from "../../src/db/questions.ts";
import review from "../../src/skills/monthly-sales-review/SKILL.md?raw";

// The shared skill, as the file the Worker will serve. A skill is text, so nothing
// else notices when a tool is renamed and the skill still sends the model to it.

/** The digest of every published version. A new text needs a new version, and a line here. */
const VERSIONS: Record<string, string> = {
	"1.0.0": "sha256:5f8a6b9ea271a6010c90b5bfc38553d27d85d782d21511b48afaea68a182452f",
};

/** Words like list_orders or top_products. */
const SNAKE_CASE = /\b[a-z]+(?:_[a-z]+)+\b/g;

/** The tools the review works with. All of them only read, so a new tool that writes is refused here without anyone adding it to a list. */
const MAY_USE = ["answer_business_question", "get_company_settings", "get_sales_summary", "list_orders", "search_sales_policy"];

describe("the monthly-sales-review skill", () => {
	let entry: Awaited<ReturnType<typeof skillEntry>>;
	// Throws when the header breaks a rule of the Agent Skills format.
	beforeAll(async () => {
		entry = await skillEntry("monthly-sales-review", { "SKILL.md": review });
	});

	it("has a header that an app can use", () => {
		expect(entry.uri).toBe("skill://monthly-sales-review/SKILL.md");
		expect(entry.frontmatter.name).toBe("monthly-sales-review");
		// The format's limit. An app loads every description, in every chat.
		expect(entry.frontmatter.description.length).toBeLessThanOrEqual(1024);
		expect(entry.frontmatter.description).toMatch(/use it when/i);
	});

	it("has a new version whenever its text changes", () => {
		const { version } = entry.frontmatter.metadata as { version: string };
		const [file] = entry.resources as { digest: string }[];
		expect({ [version]: file?.digest }, "the text changed: raise the version in SKILL.md, and add its digest here").toEqual({ [version]: VERSIONS[version] });
	});

	it("has the same bytes on every computer", () => {
		expect(review).not.toContain("\r");
	});

	it("only names tools and questions that exist", () => {
		const names = new Set(review.match(SNAKE_CASE));
		const known = new Set<string>([...TOOL_NAMES, ...QUESTION_NAMES]);
		expect([...names].filter((name) => !known.has(name))).toEqual([]);
	});

	it("only groups sales in ways the tool has", () => {
		const groups = [...review.matchAll(/groupBy (\w+)/g)].map((match) => match[1]);
		expect(groups.length).toBeGreaterThan(0);
		for (const group of groups) expect(GROUPS).toContain(group);
	});

	it("only sends the model to tools that read", () => {
		expect(TOOL_NAMES.filter((tool) => review.includes(tool))).toEqual(MAY_USE);
	});

	it("holds no company's data", () => {
		// IDs, order numbers and addresses. The sample data's look like SO-2026-0104 and name@shop.example.
		expect(review).not.toMatch(/\b[A-Za-z0-9]{32}\b|\bSO-\d|@/);
	});
});
