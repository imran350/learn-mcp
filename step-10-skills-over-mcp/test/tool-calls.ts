import type { ToolName } from "../src/call-log.ts";
import { COMPARISON_NAMES } from "../src/db/designs.ts";
import { GROUPS, QUESTION_NAMES } from "../src/db/questions.ts";
import { callTool, type Connection, type ToolResult } from "./helpers.ts";

// Every way to read through a tool. The data matrix makes these calls as the
// Worker's own role, the query check as the branch owner. create_order writes,
// so each of them calls it separately. So do the other tools that write.

type Call = { tool: string; args: Record<string, unknown> };

export const READS: Call[] = [
	{ tool: "who_am_i", args: {} },
	{ tool: "list_company_members", args: {} },
	{ tool: "list_my_companies", args: {} },
	{ tool: "get_company_settings", args: {} },
	{ tool: "describe_schema", args: {} },
	...QUESTION_NAMES.map((question) => ({ tool: "answer_business_question", args: { question, limit: 50 } })),
	...COMPARISON_NAMES.map((question) => ({ tool: "compare_designs", args: { question } })),
	...GROUPS.map((groupBy) => ({ tool: "get_sales_summary", args: { groupBy, limit: 50 } })),
	{ tool: "list_orders", args: { limit: 50 } },
	// Letters that customers and products of every company have in their names.
	{ tool: "list_orders", args: { limit: 50, customer: "o", product: "s" } },
	{ tool: "open_order_form", args: {} },
	{ tool: "open_order_form", args: { customer: "o", items: [{ product: "s", quantity: 2 }, { product: "drill" }] } },
	{ tool: "answer_business_question", args: { question: "quiet_customers", from: "2026-03-01", to: "2026-04-30" } },
	// The first two find something in a company made by addMarkedCompany(), the last two in the sample data.
	{ tool: "search_sales_policy", args: { question: "What do new customers get off?" } },
	{ tool: "find_products", args: { need: "a drill for a job" } },
	{ tool: "find_products", args: { need: "boxes for packing orders" } },
	// By its code, which is another query.
	{ tool: "find_products", args: { need: "a bin in 40L" } },
];

/** One input each tool accepts, so that a refusal can only be about what a test adds to it. */
export const VALID: Record<ToolName, Record<string, unknown>> = {
	add_policy_document: { document: "opening-hours", text: "# Opening hours\n\n1. The shop opens at nine.\n" },
	answer_business_question: { question: "best_customers" },
	compare_designs: { question: "revenue_by_city" },
	create_order: { customer: "Nobody Trading", items: [{ product: "Nothing", quantity: 1 }], requestId: "tenant-context-1" },
	describe_schema: {},
	find_products: { need: "a drill for a job" },
	get_company_settings: {},
	get_sales_summary: { groupBy: "month" },
	invite_member: { email: "invited@example.test" },
	list_company_members: {},
	list_my_companies: {},
	list_orders: {},
	open_order_form: {},
	remove_member: { email: "nobody-here@example.test" },
	search_sales_policy: { question: "What do new customers get off?" },
	update_company_playbook: { signOffSteps: ["The owner signs every order."] },
	update_company_settings: { currency: "PKR" },
	who_am_i: {},
};

/** The tools that change something. READS leaves them out. */
export const WRITES = ["add_policy_document", "create_order", "invite_member", "remove_member", "update_company_playbook", "update_company_settings"];

export const TOOL_NAMES = [...new Set(READS.map((call) => call.tool)), ...WRITES].sort();

/** Runs `run` for every item, at most `limit` at a time, so Neon isn't flooded with connections. */
export async function each<T, R>(items: T[], run: (item: T) => Promise<R>, limit = 12): Promise<R[]> {
	const results: R[] = [];
	const queue = [...items.entries()];
	const worker = async () => {
		for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await run(next[1]);
	};
	await Promise.all(Array.from({ length: limit }, worker));
	return results;
}

/** open_order_form makes a new requestId on every call. The tests that compare two answers need them the same. */
const withoutRequestId = (reply: ToolResult): ToolResult => {
	const id = reply.structuredContent?.requestId;
	return typeof id === "string" ? (JSON.parse(JSON.stringify(reply).replaceAll(id, "a-new-request-id")) as ToolResult) : reply;
};

/** Every read, as every one of these people. */
export async function allReads<Name extends string>(
	people: Record<Name, Connection>,
): Promise<{ who: Name; call: string; tool: string; args: Call["args"]; reply: ToolResult }[]> {
	const jobs = (Object.keys(people) as Name[]).flatMap((who) => READS.map((read) => ({ who, ...read })));
	return each(jobs, async (job) => ({
		...job,
		call: `${job.who}: ${job.tool} ${JSON.stringify(job.args)}`,
		reply: withoutRequestId(await callTool(people[job.who].token, job.tool, job.args)),
	}));
}
