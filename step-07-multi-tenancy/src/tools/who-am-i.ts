import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { auth } from "../auth/index.ts";
import { ROLES } from "../tenant/context.ts";
import type { ToolContext } from "./context.ts";
import type { RunTool } from "./errors.ts";

const outputSchema = z.object({
	userId: z.string().describe("The signed-in user's ID."),
	email: z.string().describe("The signed-in user's email address."),
	companyId: z.string().describe("The company this connection is for, chosen when the user connected."),
	companyName: z.string().describe("That company's name."),
	role: z.enum(ROLES).describe("The user's current role in that company: member or admin."),
});

/**
 * Says who the server thinks is calling. Everything comes from the verified
 * token and a fresh D1 lookup (the tenant context), never from the model, so it
 * takes no input at all and refuses any it is given.
 */
export function registerWhoAmI(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"who_am_i",
		{
			title: "Who am I",
			description:
				"Show which Stockroom user this connection is signed in as, which company it is for, and the user's role there (member or admin). Use this when the user asks who they are signed in as, which company they're working in, or why they can't do something an admin can.",
			inputSchema: z.strictObject({}),
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () =>
			run("who_am_i", "Try again in a moment.", async () => {
				const { adapter } = await auth.$context;
				const [user, company] = await Promise.all([
					adapter.findOne<{ email: string }>({ model: "user", where: [{ field: "id", value: ctx.userId }] }),
					adapter.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: ctx.orgId }] }),
				]);

				const output = {
					userId: ctx.userId,
					email: user?.email ?? "unknown",
					companyId: ctx.orgId,
					companyName: company?.name ?? "unknown",
					role: ctx.role,
				};
				const text = `Signed in as ${output.email}, working in ${output.companyName} as ${output.role === "admin" ? "an admin" : "a member"}.`;
				return { content: [{ type: "text", text }], structuredContent: output };
			}),
	);
}
