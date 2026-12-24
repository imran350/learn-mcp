import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller.ts";
import { forTenant } from "../db/client.ts";
import { answerQuestion, QUESTION_NAMES, QUESTIONS } from "../db/questions.ts";
import { toolError, withDbErrors } from "./errors.ts";
import { asTable, fromInput, periodProblem, toInput } from "./shared.ts";

const inputSchema = z
	.object({
		question: z
			.enum(QUESTION_NAMES)
			.describe(`Which question to answer. ${QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].meaning}`).join(" ")}`),
		from: fromInput,
		to: toInput,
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
				"Get real figures from the user's company's sales: revenue by category or city, slow products, quiet customers, order sizes, price changes and more. Use this for a sales question the other tools don't cover, and never estimate these numbers yourself. For totals by month, product or customer prefer get_sales_summary, and to see individual orders use list_orders. Pick the closest question, and set from and to when the user names a period (for 'last month', work out its first and last day). For a comparison between two periods, call it once for each. If no question fits, tell the user which ones are available instead of guessing. The company is always the one the user signed in to.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ question, from, to, limit }) => {
			const problem = periodProblem(from, to);
			if (problem) return toolError(problem);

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
