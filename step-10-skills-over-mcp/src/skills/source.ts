import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { type SkillSource, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { logSkillRequest, type SkillMethod, type SkillName } from "../call-log.ts";
import { errorCode } from "../error-code.ts";
import { readPlaybook } from "../playbook.ts";
import type { ToolContext } from "../tools/context.ts";
import { companyPlaybookSkill } from "./company-playbook.ts";
import monthlySalesReview from "./monthly-sales-review/SKILL.md?raw";

/** One skill, as this server keeps it. */
export interface ServedSkill {
	name: SkillName;
	/** Its files, by their path in the skill's folder. Called only when a request needs them. */
	files: () => Promise<Record<string, string>>;
}

/**
 * The skills that every caller may see. They are the same for all companies, so
 * they may hold no company's data, and may only send the model to tools that
 * find the company themselves.
 *
 * Each has its folder here, beside the tools it uses. Git keeps its history, the
 * version is in its SKILL.md, and test/unit/skills.test.ts refuses a changed text
 * with an old version.
 */
const SHARED_SKILLS: readonly ServedSkill[] = [{ name: "monthly-sales-review", files: async () => ({ "SKILL.md": monthlySalesReview }) }];

/**
 * EVERY SKILL THIS CALLER MAY SEE: the shared ones, and their own company's
 * playbook. The playbook has one address for everyone, and what is behind it
 * comes from ctx, so there is no other company's playbook to ask for.
 *
 * It is offered even when the company has saved nothing: then it says so, and how
 * to fill it in.
 */
export function skillsFor(ctx: Pick<ToolContext, "forTenant">): ServedSkill[] {
	return [{ name: "company-playbook", files: async () => ({ "SKILL.md": companyPlaybookSkill(await readPlaybook(ctx)) }) }, ...SHARED_SKILLS];
}

/** The address of a skill's folder. Never with a company in it: that comes from the token. */
const folderOf = ({ name }: ServedSkill) => `skill://${name}/`;

/**
 * Answers the SDK's three questions about skills for ONE caller: which are there,
 * what is this one, and what is in this file. `skills` is everything this caller
 * may see, so a skill that isn't in it doesn't exist for them, by any route.
 */
export function skillSource(ctx: Pick<ToolContext, "orgId" | "userId" | "clientId" | "requestId">, skills: readonly ServedSkill[]): SkillSource {
	const find = (uri: string) => skills.find((skill) => uri.startsWith(folderOf(skill)));
	const entry = async (skill: ServedSkill) => skillEntry(skill.name, await skill.files());

	/**
	 * Logs the request, and keeps what went wrong on this side. The SDK would send
	 * a thrown error's own message to the app, and Postgres puts table names and
	 * row values in those.
	 */
	async function answer<T>(method: SkillMethod, skill: ServedSkill | undefined, body: () => Promise<T>): Promise<T> {
		const started = Date.now();
		// Our own name for it, never the address that was asked for.
		const what = { method, skill: method === "skills/list" ? undefined : (skill?.name ?? ("unknown" as const)) };
		let result: T;
		try {
			result = await body();
		} catch (error) {
			logSkillRequest(ctx, { ...what, outcome: "failed", code: errorCode(error), ms: Date.now() - started });
			throw new ProtocolError(ProtocolErrorCode.InternalError, "The server could not load its skills just now. Nothing was changed. Try again in a moment.");
		}
		const found = result !== undefined;
		logSkillRequest(ctx, { ...what, outcome: found ? "ok" : "refused", ...(found ? {} : { code: "not_found" }), ms: Date.now() - started });
		return result;
	}

	return {
		// If one skill can't load, the whole list fails. Left out of the list, it would
		// look to an app as if it had been taken away.
		list: () => answer("skills/list", undefined, async () => ({ skills: await Promise.all(skills.map(entry)) })),

		get(uri) {
			const skill = find(uri);
			return answer("skills/get", skill, async () => (skill && uri === `${folderOf(skill)}SKILL.md` ? entry(skill) : undefined));
		},

		read(uri) {
			const skill = find(uri);
			return answer("resources/read", skill, async () => {
				if (!skill) return undefined;
				const files = await skill.files();
				const path = uri.slice(folderOf(skill).length);
				// hasOwn, or an address ending in "constructor" would find something.
				return Object.hasOwn(files, path) ? { text: files[path] as string, mimeType: "text/markdown" } : undefined;
			});
		},
	};
}
