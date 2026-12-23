import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { forTenant } from "../db/client.ts";
import { type AnswerRow, answerQuestion, QUESTION_NAMES, QUESTIONS } from "../db/questions.ts";
import { toolError, withDbErrors } from "./errors.ts";

const inputSchema = z
	.object({
		question: z
			.enum(QUESTION_NAMES)
			.describe(`Which question to answer. ${QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].meaning}`).join(" ")}`),
		from: z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first order."),
		to: z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave out to run to the latest order."),
		limit: z.number().int().min(1).max(50).default(12).describe("The most rows to return."),
	})
	.strict();

const outputSchema = z.object({
	question: z.enum(QUESTION_NAMES),
	meaning: z.string().describe("What the rows show and how they are sorted."),
	rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).describe("The answer. Money has no currency recorded."),
	truncated: z.boolean().describe("True when there are more rows than the limit."),
	firstOrderDate: z.string().nullable().describe("The company's first order date, whatever period was asked for. Null means it has no orders."),
	lastOrderDate: z.string().nullable().describe("The company's latest order date, whatever period was asked for."),
});

function asTable(rows: AnswerRow[]): string {
	const columns = Object.keys(rows[0] ?? {});
	return [columns, ...rows.map((row) => columns.map((c) => String(row[c] ?? "none")))].map((cells) => cells.join(" | ")).join("\n");
}

/**
 * Answers one of ten named questions. The name picks a query we wrote; dates
 * and the limit are passed as parameters. There is no way to send SQL.
 */
export function registerAnswerBusinessQuestion(server: McpServer, caller: Caller): void {
	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales question",
			description:
				"Get real figures from the user's company's sales: revenue by month, category or city, top and slow products, best and quiet customers, order sizes and price changes. Use this whenever the user asks about their sales, customers, products or orders, and never estimate these numbers yourself. Pick the closest question, and set from and to when the user names a period (for 'last month', work out its first and last day). For a comparison between two periods, call it once for each. If no question fits, tell the user which ones are available instead of guessing. The company is always the one the user signed in to.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ question, from, to, limit }) => {
			if (from && to && from > to) return toolError(`from (${from}) is after to (${to}). Swap them and call again.`);

			return withDbErrors(
				caller,
				"answer_business_question",
				"Nothing was changed. Try once more, then tell the user the sales database is unavailable.",
				async () => {
					const answer = await forTenant(caller, (db) => answerQuestion(db, question, { from, to, limit }));
					const { meaning } = QUESTIONS[question];

					let text: string;
					if (answer.firstOrderDate === null) text = "This company has no orders yet, so there are no sales figures.";
					else if (answer.rows.length === 0)
						text = `Nothing to show for ${question} in that period. This company's orders run from ${answer.firstOrderDate} to ${answer.lastOrderDate}.`;
					else text = `${meaning}\n${asTable(answer.rows)}${answer.truncated ? "\nThere are more rows: raise limit to see them." : ""}`;

					return { content: [{ type: "text", text }], structuredContent: { question, meaning, ...answer } };
				},
			);
		},
	);
}
