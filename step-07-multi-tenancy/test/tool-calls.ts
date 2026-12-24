import { COMPARISON_NAMES } from "../src/db/designs.ts";
import { GROUPS, QUESTION_NAMES } from "../src/db/questions.ts";
import { callTool, type Connection, type ToolResult } from "./helpers.ts";

// Every way to read through a tool. The data matrix makes these calls as the
// Worker's own role, the query check as the branch owner. create_order writes,
// so each of them calls it separately.

type Call = { tool: string; args: Record<string, unknown> };

export const READS: Call[] = [
	{ tool: "who_am_i", args: {} },
	{ tool: "list_company_members", args: {} },
	{ tool: "describe_schema", args: {} },
	...QUESTION_NAMES.map((question) => ({ tool: "answer_business_question", args: { question, limit: 50 } })),
	...COMPARISON_NAMES.map((question) => ({ tool: "compare_designs", args: { question } })),
	...GROUPS.map((groupBy) => ({ tool: "get_sales_summary", args: { groupBy, limit: 50 } })),
	{ tool: "list_orders", args: { limit: 50 } },
	// Letters that customers and products of every company have in their names.
	{ tool: "list_orders", args: { limit: 50, customer: "o", product: "s" } },
	{ tool: "answer_business_question", args: { question: "quiet_customers", from: "2026-03-01", to: "2026-04-30" } },
];

export const TOOL_NAMES = [...new Set(READS.map((call) => call.tool)), "create_order"].sort();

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

/** Every read, as every one of these people. */
export async function allReads<Name extends string>(
	people: Record<Name, Connection>,
): Promise<{ who: Name; call: string; tool: string; args: Call["args"]; reply: ToolResult }[]> {
	const jobs = (Object.keys(people) as Name[]).flatMap((who) => READS.map((read) => ({ who, ...read })));
	return each(jobs, async (job) => ({
		...job,
		call: `${job.who}: ${job.tool} ${JSON.stringify(job.args)}`,
		reply: await callTool(people[job.who].token, job.tool, job.args),
	}));
}
