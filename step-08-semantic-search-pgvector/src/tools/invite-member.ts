import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { INVITATIONS_URL } from "../auth/index.ts";
import { inviteMember } from "../auth/members.ts";
import { ROLES } from "../tenant/roles.ts";
import type { ToolContext } from "./context.ts";
import { adminOnly, type RunTool, toolError } from "./errors.ts";
import { emailInput } from "./shared.ts";

const outputSchema = z.object({
	email: z.string().describe("The address that was invited."),
	role: z.enum(ROLES).describe("The role they will have once they accept."),
	expiresAt: z.string().describe("When the invitation runs out, in ISO 8601 format, in UTC."),
	acceptAt: z.string().describe("The page where they sign in and accept. The admin must send them this address."),
});

export function registerInviteMember(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"invite_member",
		{
			title: "Invite a member",
			description:
				"Invite someone to the user's current company by email, as a member or an admin. An admin can invite and remove people, change settings and replace sales policies, so use the admin role only when the user asks for it. Stockroom sends no email: give the user the acceptAt address to pass on, and say that the person must sign in there with the invited email, which Stockroom's support must have verified first. Inviting the same address again renews the invitation and its role. Only company admins may use this; for anyone else it returns a permission error, so don't retry it for a member.",
			inputSchema: z.strictObject({
				email: emailInput.describe("The person's email address. They can only accept with this exact address, so check it with the user."),
				// The invited person's role, not the caller's. That is never an input.
				role: z.enum(ROLES).default("member").describe("The role to give them. Leave out for member."),
			}),
			outputSchema,
			// Not destructive: nobody loses anything. Idempotent: one invitation per address.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ email, role }) =>
			run("invite_member", "The invitation may or may not have been saved. It is safe to send the same one again.", async () => {
				const refused = adminOnly(ctx, "invite people");
				if (refused) return refused;

				const result = await inviteMember(ctx, email, role);
				if (!result.invited) return toolError(`Nobody was invited. ${result.problem}`);

				const output = { email, role, expiresAt: result.expiresAt.toISOString(), acceptAt: INVITATIONS_URL };
				const text = `Invited ${email} as ${role === "admin" ? "an admin" : "a member"}, until ${output.expiresAt}. No email was sent. Ask them to open ${INVITATIONS_URL}, sign in with ${email} and accept. Stockroom's support must verify that address first.`;
				return { content: [{ type: "text", text }], structuredContent: output };
			}),
	);
}
