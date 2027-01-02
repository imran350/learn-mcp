import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type CompanyPlaybook, PLAYBOOK_LIMITS, playbookSchema, productTermsSchema, savePlaybook, signOffStepsSchema, targetSchema } from "../playbook.ts";
import type { ToolContext } from "./context.ts";
import { adminOnly, type RunTool } from "./errors.ts";

const { productTerms, signOffSteps, characters } = PLAYBOOK_LIMITS;
const WHOLE_LIST = `The whole list: it replaces the old one. At most`;

const inputSchema = z
	.strictObject({
		monthlyTarget: targetSchema.optional().describe("The sales total to aim for in a calendar month, in the company's own currency. Send null to remove it."),
		quarterlyTarget: targetSchema.optional().describe("The same for a quarter of the company's fiscal year."),
		yearlyTarget: targetSchema.optional().describe("The same for the company's fiscal year."),
		productTerms: productTermsSchema
			.optional()
			.describe(`What applies to certain products, such as 'Steel shelves: delivered flat-packed, without assembly.' ${WHOLE_LIST} ${productTerms} lines of ${characters} characters. Send [] to empty it.`),
		signOffSteps: signOffStepsSchema
			.optional()
			.describe(`Who has to approve what, such as 'An order above 100,000: the sales manager.' ${WHOLE_LIST} ${signOffSteps} lines of ${characters} characters. Send [] to empty it.`),
	})
	.refine((change) => Object.values(change).some((value) => value !== undefined), "Send at least one thing to change.");

const outputSchema = playbookSchema.extend({
	previous: playbookSchema.describe("The playbook before this change. Nothing else keeps it, so use it if the user wants something back."),
});

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
const describe = ({ monthlyTarget, quarterlyTarget, yearlyTarget, productTerms, signOffSteps }: CompanyPlaybook): string =>
	`Targets: ${monthlyTarget ?? "none"} a month, ${quarterlyTarget ?? "none"} a quarter, ${yearlyTarget ?? "none"} a fiscal year. ${count(productTerms.length, "product term")} and ${count(signOffSteps.length, "sign-off step")}.`;

/** Changes the company's playbook, which its people get as the company-playbook skill. */
export function registerUpdateCompanyPlaybook(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"update_company_playbook",
		{
			title: "Update the company playbook",
			description:
				"Change the user's current company's playbook, for everyone in it: its sales targets, product terms and sign-off steps. Everyone's app gets them as the company-playbook skill. Send only what the user asked to change; the rest stays. A list replaces the whole old list, so to add or change one line, first look up the current list in that skill and send all the lines that should be there. If you can't see it, ask the user for the whole list. Use the user's own words, and don't add a term, step or amount yourself. A target isn't the monthly sales threshold, which update_company_settings changes. Afterwards each app asks its user to approve the changed skill, and it can take a while to show. Only company admins may use this; for anyone else it returns a permission error, so don't retry it for a member.",
			inputSchema,
			outputSchema,
			// Destructive: it replaces the old values, which aren't kept anywhere.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async (change) =>
			run("update_company_playbook", "The change may or may not have been saved. It is safe to send the same change again.", async () => {
				const refused = adminOnly(ctx, "change the company's playbook");
				if (refused) return refused;

				const { playbook, previous } = await savePlaybook(ctx, change);
				const text = `Saved. ${describe(playbook)} Before this change: ${describe(previous)}`;
				return { content: [{ type: "text", text }], structuredContent: { ...playbook, previous } };
			}),
	);
}
