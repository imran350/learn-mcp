import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { beforeAll, describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../../src/call-log.ts";
import { GROUPS, QUESTION_NAMES } from "../../src/db/questions.ts";
import { EMPTY_PLAYBOOK } from "../../src/playbook.ts";
import template from "../../src/skills/company-playbook/SKILL.template.md?raw";
import review from "../../src/skills/monthly-sales-review/SKILL.md?raw";
import { manifestOf } from "../skill-files.ts";

// Our own words in each skill, as the files the Worker is built with. A skill is
// text, so nothing else notices when a tool is renamed and the skill still sends
// the model to it. What a company adds to its playbook is in playbook.test.ts.

/** The digest of every version. A new text needs a new version, and a line here. */
const VERSIONS: Record<string, Record<string, string>> = {
	"monthly-sales-review": { "1.0.0": "sha256:5f8a6b9ea271a6010c90b5bfc38553d27d85d782d21511b48afaea68a182452f" },
	"company-playbook": { "1.0.0": "sha256:94f4e3c0d707af47cb68d102c7190090686a3015e1868aa447fbe1c92594b394" },
};

/** Words like list_orders or top_products. */
const SNAKE_CASE = /\b[a-z]+(?:_[a-z]+)+\b/g;

describe.each([
	["monthly-sales-review", review],
	["company-playbook", template],
])("the %s skill", (name, text) => {
	let entry: Awaited<ReturnType<typeof skillEntry>>;
	// Throws when the header breaks a rule of the Agent Skills format.
	beforeAll(async () => {
		entry = await skillEntry(name, { "SKILL.md": text });
	});

	it("has a header that an app can use", () => {
		expect(entry.uri).toBe(`skill://${name}/SKILL.md`);
		expect(entry.frontmatter.name).toBe(name);
		// The format's limit. An app loads every description, in every chat.
		expect(entry.frontmatter.description.length).toBeLessThanOrEqual(1024);
		expect(entry.frontmatter.description).toMatch(/use it when/i);
	});

	it("has a new version whenever its text changes", async () => {
		const { version } = entry.frontmatter.metadata as { version: string };
		const { digest } = await manifestOf(entry.uri, text);
		expect({ [version]: digest }, "the text changed: raise the version in its file, and add its digest here").toEqual({ [version]: VERSIONS[name]?.[version] });
	});

	it("has the same bytes on every computer", () => {
		expect(text).not.toContain("\r");
	});

	it("only names tools and questions that exist", () => {
		const names = new Set(text.match(SNAKE_CASE));
		const known = new Set<string>([...TOOL_NAMES, ...QUESTION_NAMES]);
		expect([...names].filter((name) => !known.has(name))).toEqual([]);
	});

	it("holds no company's data", () => {
		// IDs, order numbers and addresses. The sample data's look like SO-2026-0104 and name@shop.example.
		expect(text).not.toMatch(/\b[A-Za-z0-9]{32}\b|\bSO-\d|@/);
	});
});

describe("the monthly-sales-review skill", () => {
	it("only groups sales in ways the tool has", () => {
		const groups = [...review.matchAll(/groupBy (\w+)/g)].map((match) => match[1]);
		expect(groups.length).toBeGreaterThan(0);
		for (const group of groups) expect(GROUPS).toContain(group);
	});

	it("only sends the model to tools that read", () => {
		// All of these only read, so a new tool that writes is refused here without anyone adding it to a list.
		const mayUse = ["answer_business_question", "get_company_settings", "get_sales_summary", "list_orders", "search_sales_policy"];
		expect(TOOL_NAMES.filter((tool) => review.includes(tool))).toEqual(mayUse);
	});
});

describe("the company-playbook skill", () => {
	it("explains every part that a playbook has, and has one place for the company's own", () => {
		for (const target of ["monthlyTarget", "quarterlyTarget", "yearlyTarget"]) expect(template).toContain(`\`${target}\``);
		expect(Object.keys(EMPTY_PLAYBOOK)).toEqual(["monthlyTarget", "quarterlyTarget", "yearlyTarget", "productTerms", "signOffSteps"]);
		expect(template.split("{{PLAYBOOK}}")).toHaveLength(2);
	});

	it("names one tool that writes, and only to say that an admin uses it", () => {
		const writes = TOOL_NAMES.filter((tool) => /^(add|create|invite|remove|update)_/.test(tool) && template.includes(tool));
		expect(writes).toEqual(["update_company_playbook"]);
		expect(template).toContain("An admin of the company can add it with `update_company_playbook`.");
	});
});
