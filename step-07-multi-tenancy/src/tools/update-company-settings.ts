import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { saveSettings, settingsSchema } from "../settings.ts";
import type { ToolContext } from "./context.ts";
import { adminOnly, type RunTool } from "./errors.ts";
import { describeSettings } from "./get-company-settings.ts";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

const inputSchema = z
	.strictObject({
		currency: z
			.string()
			.trim()
			.toUpperCase()
			.refine((code) => CURRENCIES.has(code), "currency must be an ISO 4217 code, such as PKR, USD or EUR.")
			.optional()
			.describe("The company's currency, as an ISO 4217 code such as PKR, USD or EUR."),
		fiscalYearStartMonth: z.number().int().min(1).max(12).optional().describe("The month the fiscal year starts: 1 for January, 7 for July."),
		monthlySalesThreshold: z
			.number()
			.positive()
			.max(999_999_999_999)
			.multipleOf(0.01)
			.nullable()
			.optional()
			.describe("A monthly sales total, in the company's own currency, that it wants to know it has reached. Send null to remove it."),
	})
	.refine((change) => Object.values(change).some((value) => value !== undefined), "Send at least one setting to change.");

export function registerUpdateCompanySettings(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"update_company_settings",
		{
			title: "Update company settings",
			description:
				"Change the user's current company's settings, for everyone in it: its currency, the month its fiscal year starts, or its monthly sales threshold. Send only the settings the user asked to change; the others stay as they are. Changing the currency doesn't convert any amount. Only company admins may use this; for anyone else it returns a permission error, so don't retry it for a member.",
			inputSchema,
			outputSchema: settingsSchema,
			// Destructive: it replaces the old value, which isn't kept anywhere.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async (change) =>
			run("update_company_settings", "The change may or may not have been saved. It is safe to send the same change again.", async () => {
				const refused = adminOnly(ctx, "change the company's settings");
				if (refused) return refused;

				const { settings, cacheCleared } = await saveSettings(ctx, change);
				const text = `Saved. ${describeSettings(settings)}${cacheCleared ? "" : " The old settings may still show for a few minutes."}`;
				return { content: [{ type: "text", text }], structuredContent: settings };
			}),
	);
}
