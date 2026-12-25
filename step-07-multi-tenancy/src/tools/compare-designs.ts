import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client.ts";
import { ANOMALY_KINDS, type AnomalyKind, COMPARISON_NAMES, compareDesigns } from "../db/designs.ts";
import type { TenantContext } from "../tenant/context.ts";
import type { RunTool } from "./errors.ts";

// Keeps the reply small on a messy sheet; the total is always reported.
const MAX_ROWS = 25;

const outputSchema = z.object({
	question: z.enum(COMPARISON_NAMES),
	sheetRows: z.number().int().describe("Rows in the company's old spreadsheet."),
	unreadableRows: z.number().int().describe("Spreadsheet rows left out of its totals, because a cell lists several numbers."),
	flatTotal: z.number().describe("Total revenue the spreadsheet can add up."),
	normalizedTotal: z.number().describe("Total revenue from the normalized tables."),
	differences: z
		.array(
			z.object({
				label: z.string(),
				flat: z.number().nullable().describe("The spreadsheet's answer. Null: it has no figure for this label."),
				normalized: z.number().nullable().describe("The normalized tables' answer. Null: this label doesn't exist there."),
				difference: z.number().describe("Spreadsheet minus normalized."),
			}),
		)
		.describe(`Only the labels where the two designs disagree, biggest difference first, at most ${MAX_ROWS}.`),
	differenceCount: z.number().int(),
	matchingCount: z.number().int().describe("How many labels both designs agree on."),
	anomalies: z
		.array(
			z.object({
				kind: z.enum(Object.keys(ANOMALY_KINDS) as [AnomalyKind, ...AnomalyKind[]]),
				subject: z.string().describe("The customer, product or order it concerns."),
				detail: z.string(),
				why: z.string().describe("Which design problem causes it."),
			}),
		)
		.describe(`Problems found in the spreadsheet itself, at most ${MAX_ROWS}.`),
	anomalyCount: z.number().int(),
});

/** Runs one fixed question against both designs and reports where they disagree, and why. */
export function registerCompareDesigns(server: McpServer, ctx: TenantContext, run: RunTool): void {
	server.registerTool(
		"compare_designs",
		{
			title: "Compare the old spreadsheet with the new design",
			description:
				"Run one revenue question against both the company's old flat spreadsheet and today's normalized tables, and report where the answers differ and the problems in the spreadsheet that cause it: a customer with two cities, a product under two categories, several products in one cell, and facts that a single deletion would erase. Use this when the user asks why the old spreadsheet gave wrong or conflicting answers, or why the data was split into several tables. For ordinary sales questions use answer_business_question: its figures are the correct ones.",
			inputSchema: z
				.object({
					question: z
						.enum(COMPARISON_NAMES)
						.describe(
							"The revenue question to ask both designs. revenue_by_city shows a customer with two cities, revenue_by_category a product under two categories, and any of them shows the rows the spreadsheet can't add up.",
						),
				})
				.strict(),
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ question }) =>
			run("compare_designs", "Nothing was changed. Try once more, then tell the user the sales database is unavailable.", async () => {
				const { rows, anomalies, totals } = await forTenant(ctx, (db) => compareDesigns(db, question));
				const different = rows.filter((r) => r.difference !== 0 || r.flat === null || r.normalized === null);
				const output = {
					question,
					sheetRows: totals.sheet_rows,
					unreadableRows: totals.unreadable_rows,
					flatTotal: totals.flat,
					normalizedTotal: totals.normalized,
					differences: different.slice(0, MAX_ROWS),
					differenceCount: different.length,
					matchingCount: rows.length - different.length,
					anomalies: anomalies.slice(0, MAX_ROWS).map((a) => ({ ...a, why: ANOMALY_KINDS[a.kind] })),
					anomalyCount: anomalies.length,
				};
				if (output.sheetRows === 0) {
					return {
						content: [{ type: "text", text: "This company has no old spreadsheet loaded, so there is nothing to compare." }],
						structuredContent: output,
					};
				}
				const text = [
					`${question}: the spreadsheet adds up to ${output.flatTotal}, the normalized tables to ${output.normalizedTotal}. ${output.unreadableRows} of ${output.sheetRows} spreadsheet rows couldn't be added up.`,
					`${output.differenceCount} label(s) differ, ${output.matchingCount} match.`,
					...output.differences.map((d) => `- ${d.label}: spreadsheet ${d.flat ?? "none"}, normalized ${d.normalized ?? "none"}`),
					`${output.anomalyCount} problem(s) in the spreadsheet:`,
					...output.anomalies.map((a) => `- ${a.subject}: ${a.detail}. ${a.why}`),
				].join("\n");
				return { content: [{ type: "text", text }], structuredContent: output };
			}),
	);
}
