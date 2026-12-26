import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { emailOf } from "../auth/index.ts";
import { removeMember } from "../auth/members.ts";
import type { ToolContext } from "./context.ts";
import { adminOnly, type RunTool, toolError } from "./errors.ts";
import { emailInput } from "./shared.ts";

const outputSchema = z.object({
	email: z.string().describe("The address that was removed."),
	removed: z.boolean().describe("True: they were in the company and no longer are."),
	invitationCancelled: z.boolean().describe("True: an invitation to this address was waiting, and can't be accepted any more."),
});

export function registerRemoveMember(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"remove_member",
		{
			title: "Remove a member",
			description:
				"Remove someone from the user's current company by email, or cancel an invitation they haven't accepted. They lose access on their next call, in every app they connected to this company. Nothing they recorded is deleted. Confirm the person with the user before calling this: bringing them back takes a new invitation. It can't remove the user themselves. Only company admins may use this; for anyone else it returns a permission error, so don't retry it for a member.",
			inputSchema: z.strictObject({ email: emailInput.describe("The person's email address, as list_company_members shows it.") }),
			outputSchema,
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ email }) =>
			run("remove_member", "The person may or may not have been removed. Call remove_member again with the same email: it finishes the job.", async () => {
				const refused = adminOnly(ctx, "remove people");
				if (refused) return refused;
				// So the company always keeps an admin: whoever is calling.
				if ((await emailOf(ctx.userId)) === email) {
					return toolError("You can't remove yourself, so nothing was changed. Ask another admin of this company to do it.");
				}

				const result = await removeMember(ctx, email);
				if (!result.removed && !result.invitationCancelled) {
					return toolError(`Nobody in this company has the email ${email}, and no invitation to it is waiting. Use list_company_members to check it.`);
				}
				const text = result.removed
					? `Removed ${email} from this company. Their access has ended.`
					: `Cancelled the invitation to ${email}. They were not in this company yet.`;
				return { content: [{ type: "text", text }], structuredContent: { email, ...result } };
			}),
	);
}
