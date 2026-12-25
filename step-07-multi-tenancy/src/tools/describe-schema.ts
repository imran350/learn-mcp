import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client.ts";
import { describeTables, TABLES, type TableName } from "../db/schema.ts";
import type { TenantContext } from "../tenant/context.ts";
import type { RunTool } from "./errors.ts";

const outputSchema = z.object({
	tables: z.array(
		z.object({
			name: z.enum(Object.keys(TABLES) as [TableName, ...TableName[]]),
			purpose: z.string().describe("What one row of this table means."),
			rowCount: z.number().int().describe("How many rows the user's own company has."),
			columns: z.array(
				z.object({
					name: z.string(),
					type: z.string().describe("The Postgres type."),
					nullable: z.boolean().describe("Whether the column may be empty."),
				}),
			),
			primaryKey: z.string().describe("The columns that identify one row."),
			foreignKeys: z.array(z.string()).describe("Links to other tables. Each includes org_id, so a row can only link within its company."),
			uniqueKeys: z.array(z.string()).describe("Columns that can't repeat within a company."),
			checks: z.array(z.string()).describe("Rules every value must pass."),
		}),
	),
});

/** The design of the sales tables, read live from Postgres. Takes no input. */
export function registerDescribeSchema(server: McpServer, ctx: TenantContext, run: RunTool): void {
	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Show how the company's sales database is designed: its five tables (customers, categories, products, orders, order_items) with their columns, types, primary keys, foreign keys and rules, and how many rows the user's company has in each. Use this when the user asks how the data is organised, what is stored, how tables relate, or why the design is the way it is. It returns no sales figures: use answer_business_question for those. You don't need to call this before answer_business_question.",
			inputSchema: z.object({}).strict(),
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () =>
			run("describe_schema", "Nothing was changed. Try once more, then tell the user the sales database is unavailable.", async () => {
				const tables = await forTenant(ctx, describeTables);
				const text = tables
					.map((t) =>
						[
							`${t.name} (${t.rowCount} rows in this company): ${t.purpose}`,
							`  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}`,
							`  ${[t.primaryKey, ...t.foreignKeys, ...t.uniqueKeys].join("; ")}`,
						].join("\n"),
					)
					.join("\n");
				return { content: [{ type: "text", text }], structuredContent: { tables } };
			}),
	);
}
