import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { auth } from "../auth/index.ts";
import { type Caller, ROLES } from "../auth/caller.ts";
import { withDbErrors } from "./errors.ts";

const outputSchema = z.object({
	userId: z.string().describe("The signed-in user's ID."),
	email: z.string().describe("The signed-in user's email address."),
	companyId: z.string().describe("The company this connection is for, chosen when the user connected."),
	companyName: z.string().describe("That company's name."),
	role: z.enum(ROLES).describe("The user's current role in that company: member or admin."),
});

/**
 * Says who the server thinks is calling. Everything comes from the verified
 * token and a fresh D1 lookup (the Caller), never from the model, so it takes
 * no input at all.
 */
export function registerWhoAmI(server: McpServer, caller: Caller): void {
	server.registerTool(
		"who_am_i",
		{
			title: "Who am I",
			description:
				"Show which Stockroom user this connection is signed in as, which company it is for, and the user's role there (member or admin). Use this when the user asks who they are signed in as, which company they're working in, or why they can't do something an admin can.",
			inputSchema: z.object({}),
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () =>
			withDbErrors(caller, "who_am_i", "Try again in a moment.", async () => {
				const { adapter } = await auth.$context;
				const [user, company] = await Promise.all([
					adapter.findOne<{ email: string }>({ model: "user", where: [{ field: "id", value: caller.userId }] }),
					adapter.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: caller.orgId }] }),
				]);

				const output = {
					userId: caller.userId,
					email: user?.email ?? "unknown",
					companyId: caller.orgId,
					companyName: company?.name ?? "unknown",
					role: caller.role,
				};
				const text = `Signed in as ${output.email}, working in ${output.companyName} as ${output.role === "admin" ? "an admin" : "a member"}.`;
				return { content: [{ type: "text", text }], structuredContent: output };
			}),
	);
}
