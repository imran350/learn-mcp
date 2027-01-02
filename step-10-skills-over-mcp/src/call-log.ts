import { z } from "zod";
import type { TenantContext, TenantRejection } from "./tenant/context.ts";
import { tenantName } from "./tenant/names.ts";

/**
 * ONE LOG LINE PER TOOL CALL, and one per request for a skill: which company,
 * user and app asked for which tool or skill, and how it ended. It never holds a
 * token, an input or a result, because those carry customers' names and sales
 * figures.
 *
 * - ok: the server did what was asked.
 * - refused: nothing went wrong here, but the call wasn't allowed or its input
 *   made no sense.
 * - failed: something broke, such as the database. `code` says what.
 */

/** Every tool. The log uses these names only, never text a caller sent. */
export const TOOL_NAMES = [
	"add_policy_document",
	"answer_business_question",
	"compare_designs",
	"create_order",
	"describe_schema",
	"find_products",
	"get_company_settings",
	"get_sales_summary",
	"invite_member",
	"list_company_members",
	"list_my_companies",
	"list_orders",
	"open_order_form",
	"remove_member",
	"search_sales_policy",
	"update_company_playbook",
	"update_company_settings",
	"who_am_i",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type AskedTool = ToolName | "unknown";

/** Every skill, for the same reason. */
export const SKILL_NAMES = ["company-playbook", "monthly-sales-review"] as const;
export type SkillName = (typeof SKILL_NAMES)[number];

/** The three ways to ask for one. resources/read counts here only for a skill's file. */
export type SkillMethod = "skills/list" | "skills/get" | "resources/read";

interface Outcome {
	outcome: "ok" | "refused" | "failed";
	/** An error code or a fixed reason. Never an error's message: it can hold row values. */
	code?: string;
	/** The error code behind `code`, when that is one of our own reasons. */
	cause?: string;
	ms?: number;
}

export interface CallOutcome extends Outcome {
	tool?: AskedTool;
}

export interface SkillOutcome extends Outcome {
	method: SkillMethod;
	/** Missing for skills/list, which asks for no skill in particular. */
	skill?: SkillName | "unknown";
}

type Who = Pick<TenantContext, "orgId" | "userId" | "clientId" | "requestId"> | TenantRejection["who"];

function log(message: string, who: Who, what: Outcome): void {
	const line = {
		company: who.orgId ? tenantName({ orgId: who.orgId }) : "none",
		user: who.userId ?? "none",
		app: who.clientId,
		requestId: who.requestId,
		...what,
	};
	if (what.outcome === "failed") console.error(message, line);
	else console.log(message, line);
}

export const logCall = (who: Who, call: CallOutcome): void => log("Tool call", who, call);
export const logSkillRequest = (who: Who, request: SkillOutcome): void => log("Skill request", who, request);

const toolCallSchema = z.object({
	method: z.literal("tools/call"),
	params: z.object({ name: z.unknown() }).optional(),
});

/** The tools a request asks for. Reads a copy, so the MCP handler can still read the request. */
export async function toolsAskedFor(request: Request): Promise<AskedTool[]> {
	const body: unknown = await request
		.clone()
		.json()
		.catch(() => undefined);
	// Older clients may send several messages at once, as an array.
	return (Array.isArray(body) ? body : [body]).flatMap((message) => {
		const call = toolCallSchema.safeParse(message);
		if (!call.success) return [];
		return [TOOL_NAMES.find((name) => name === call.data.params?.name) ?? "unknown"];
	});
}

/**
 * Logs the calls that never reached a tool. The MCP library checks a call's
 * input before the tool runs, and refuses an unknown tool or a field that isn't
 * in its schema (such as another company's ID) by itself. Those are worth seeing.
 */
export function logCallsNotRun(ctx: TenantContext, asked: AskedTool[], ran: ToolName[]): void {
	const left: AskedTool[] = [...ran];
	for (const tool of asked) {
		const at = left.indexOf(tool);
		if (at >= 0) left.splice(at, 1);
		else logCall(ctx, { tool, outcome: "refused", code: tool === "unknown" ? "unknown_tool" : "invalid_input" });
	}
}
