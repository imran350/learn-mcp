import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type CompanySettings, readSettings, settingsSchema } from "../settings.ts";
import type { ToolContext } from "./context.ts";
import type { RunTool } from "./errors.ts";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The settings in words, for both settings tools. */
export function describeSettings({ currency, fiscalYearStartMonth, monthlySalesThreshold }: CompanySettings): string {
	return [
		`Currency: ${currency ?? "not set"}.`,
		`Fiscal year starts in ${MONTHS[fiscalYearStartMonth - 1]}.`,
		`Monthly sales threshold: ${monthlySalesThreshold ?? "none"}.`,
	].join(" ");
}

export function registerGetCompanySettings(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"get_company_settings",
		{
			title: "Get company settings",
			description:
				"Show the user's current company's settings: its currency, the month its fiscal year starts, and its monthly sales threshold. Use it before working out fiscal-year dates, or when the user asks how their company is set up. A change made in the last few minutes may not show yet. To change a setting, an admin uses update_company_settings.",
			inputSchema: z.strictObject({}),
			outputSchema: settingsSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () =>
			run("get_company_settings", "Try again in a moment.", async () => {
				const settings = await readSettings(ctx);
				return { content: [{ type: "text", text: describeSettings(settings) }], structuredContent: settings };
			}),
	);
}
