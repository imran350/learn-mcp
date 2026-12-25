import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { auth } from "../auth/index.ts";
import { ROLES, toRole } from "../tenant/context.ts";
import type { ToolContext } from "./context.ts";
import { type RunTool, toolError } from "./errors.ts";

// Better Auth's organization plugin caps a company at 100 members by default,
// so one page always holds everyone.
const MAX_MEMBERS = 100;

const memberSchema = z.object({
	name: z.string().describe("The member's name."),
	email: z.string().describe("The member's email address."),
	role: z.enum(ROLES).describe("Their role in the company: member or admin."),
	joinedAt: z.string().describe("When they joined the company, in ISO 8601 format, in UTC."),
});

const outputSchema = z.object({
	members: z.array(memberSchema).describe("Everyone in the caller's company, admins first."),
});

/**
 * Lists the people in the caller's company. Admins only.
 *
 * The company is the caller's (from the verified token), never an argument,
 * so even an admin can only list their own company. The role is checked here,
 * on every call, from the context built for this request, which read it from
 * D1 moments ago, so a demoted admin is refused on their next call.
 */
export function registerListCompanyMembers(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List everyone in the user's current Stockroom company with their name, email, role (member or admin) and when they joined. Only company admins may use this; for anyone else it returns a permission error, so don't retry it for a member. Use it when an admin asks who is in their company or who the admins are.",
			inputSchema: z.strictObject({}),
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () =>
			run("list_company_members", "Try again in a moment.", async () => {
				if (ctx.role !== "admin") {
					// A 403-style refusal the model can explain, not an exception.
					return toolError(
						"Forbidden (403): only company admins can list company members. You are a member of this company. Ask one of its admins if you need this list.",
					);
				}

				const { adapter } = await auth.$context;
				const memberships = await adapter.findMany<{ userId: string; role: string; createdAt: Date | string }>({
					model: "member",
					where: [{ field: "organizationId", value: ctx.orgId }],
					limit: MAX_MEMBERS,
				});
				const users = memberships.length
					? await adapter.findMany<{ id: string; name: string; email: string }>({
							model: "user",
							where: [{ field: "id", operator: "in", value: memberships.map((m) => m.userId) }],
						})
					: [];
				const byId = new Map(users.map((u) => [u.id, u]));

				const members = memberships
					.flatMap((m) => {
						const user = byId.get(m.userId);
						const role = toRole(m.role);
						if (!user || !role) return [];
						return [{ name: user.name, email: user.email, role, joinedAt: new Date(m.createdAt).toISOString() }];
					})
					.sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === "admin" ? -1 : 1));

				const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
				const text = `${members.length} member(s) in this company:\n${lines.join("\n")}`;
				return { content: [{ type: "text", text }], structuredContent: { members } };
			}),
	);
}
