import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companiesOf } from "../auth/index.ts";
import { ROLES, toRole } from "../tenant/roles.ts";
import type { ToolContext } from "./context.ts";
import type { RunTool } from "./errors.ts";

const HOW_TO_SWITCH =
	"This connection works in one company only. To work in another, disconnect Stockroom in your AI app, connect it again, and choose the other company.";

const outputSchema = z.object({
	companies: z
		.array(
			z.object({
				name: z.string().describe("The company's name."),
				role: z.enum(ROLES).describe("The user's role there."),
				current: z.boolean().describe("True for the company this connection is for. The tools see only that one."),
			}),
		)
		.describe("Every company the user belongs to, the current one first."),
	howToSwitch: z.string().describe("What the user must do to work in another company. No tool can do it for them."),
});

/**
 * Lists the caller's own companies. It gives names and roles only, no IDs: no
 * tool takes a company, so an ID would only invite the model to try one.
 */
export function registerListMyCompanies(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List the Stockroom companies the user belongs to, with their role in each, and say which one this connection is for. Use it when the user asks which companies they have, or wants to switch company or see another company's data. No tool can switch: the user must disconnect Stockroom in their AI app and connect again, choosing the other company. Tell them that instead of trying other tools.",
			inputSchema: z.strictObject({}),
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () =>
			run("list_my_companies", "Try again in a moment.", async () => {
				const companies = (await companiesOf(ctx.userId))
					.flatMap(({ id, name, role: stored }) => {
						const role = toRole(stored);
						return role ? [{ name, role, current: id === ctx.orgId }] : [];
					})
					.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));

				const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? ", this connection" : ""}`);
				const text = `${companies.length} company(ies):\n${lines.join("\n")}\n${HOW_TO_SWITCH}`;
				return { content: [{ type: "text", text }], structuredContent: { companies, howToSwitch: HOW_TO_SWITCH } };
			}),
	);
}
