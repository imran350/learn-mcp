import type { CallToolResult } from "@modelcontextprotocol/server";
import { logCall, type ToolName } from "../call-log.ts";
import { errorCode } from "../error-code.ts";
import { EmbeddingError } from "../search/embeddings.ts";
import type { TenantContext } from "../tenant/context.ts";

/** A tool error the model can read and act on, instead of an exception. */
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

/**
 * The refusal for anyone who isn't an admin, or undefined for an admin. An
 * admin tool calls this first. The role was read from D1 for this request, so a
 * demoted admin is refused on their next call.
 */
export function adminOnly(ctx: Pick<TenantContext, "role">, action: string): CallToolResult | undefined {
	if (ctx.role === "admin") return undefined;
	// A 403-style refusal the model can explain, not an exception.
	return toolError(`Forbidden (403): only company admins can ${action}. You are a member of this company, so nothing was done. Ask one of its admins.`);
}

/**
 * Runs one tool call and logs one line about it. Every tool does all of its
 * work inside this, so none can forget the log or leak an exception.
 *
 * An unexpected failure (Neon unreachable, a dropped connection, a query that
 * failed, an embedding model that didn't answer) becomes a clear, recoverable
 * error. Without this, the SDK would still answer, but with the raw exception
 * text, which tells the model nothing it can act on and can leak internals
 * (table names, SQL, a host name).
 *
 * `whatToDo` tells the model its next step after such a failure. It differs per
 * tool: a read is safe to retry, but after a failed write the model should
 * check first.
 */
export type RunTool = (tool: ToolName, whatToDo: string, body: () => Promise<CallToolResult>) => Promise<CallToolResult>;

/** Makes the runner for one request. `ran` collects the tools that started. */
export function toolRunner(ctx: Pick<TenantContext, "orgId" | "userId" | "clientId" | "requestId">, ran: ToolName[] = []): RunTool {
	return async (tool, whatToDo, body) => {
		ran.push(tool);
		const started = Date.now();
		let result: CallToolResult;
		try {
			result = await body();
		} catch (error) {
			logCall(ctx, { tool, outcome: "failed", code: errorCode(error), ms: Date.now() - started });
			const problem = error instanceof EmbeddingError ? "could not use the embedding model" : "could not reach the database";
			return toolError(`${tool} ${problem}. ${whatToDo}`);
		}
		logCall(ctx, { tool, outcome: result.isError ? "refused" : "ok", ms: Date.now() - started });
		return result;
	};
}
