import type { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type { ToolContext } from "../tools/context.ts";
import { type ServedSkill, skillsFor, skillSource } from "./source.ts";

const ONE_MINUTE_MS = 60 * 1000;

/**
 * Offers this server's skills through the Skills extension. The SDK's part is the
 * protocol: it declares the extension, answers skills/list, skills/get and
 * resources/read for skill:// addresses, checks each entry, and says "not found".
 *
 * Ours is what it can't know:
 * - which skills this caller may see, which is why this needs their context;
 * - how long an answer may be kept, and by whom. The SDK has one setting for all
 *   skills and all three methods. So it is "private", the user's own app and no
 *   shared cache, because a company's own playbook would otherwise reach the next
 *   company. A minute, so that an app which honours it asks again soon after a change.
 */
export function registerSkills(server: McpServer, ctx: ToolContext, skills: readonly ServedSkill[] = skillsFor(ctx)): void {
	new SkillsExtension({
		source: skillSource(ctx, skills),
		cacheHint: { ttlMs: ONE_MINUTE_MS, cacheScope: "private" },
	}).attach(server);
}
