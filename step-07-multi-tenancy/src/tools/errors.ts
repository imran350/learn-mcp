import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Caller } from "../auth/caller.ts";
import { errorCode } from "../error-code.ts";
import { orgPrefix } from "../tenant.ts";

/** A tool error the model can read and act on, instead of an exception. */
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

/**
 * Runs a tool body and turns any unexpected failure (Neon unreachable, a
 * dropped connection, a query that failed) into a clear, recoverable error.
 * Without this, the SDK would still answer, but with the raw exception text,
 * which tells the model nothing it can act on and can leak internals (table
 * names, SQL, a host name). The log gets the company, the tool and a code.
 *
 * `whatToDo` tells the model its next step, which differs per tool: a read is
 * safe to retry, but after a failed write the model should check first.
 */
export async function withDbErrors(
	caller: Pick<Caller, "orgId">,
	tool: string,
	whatToDo: string,
	run: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
	try {
		return await run();
	} catch (error) {
		console.error("Tool failed", { company: orgPrefix(caller.orgId), tool, code: errorCode(error) });
		return toolError(`${tool} could not reach the database. ${whatToDo}`);
	}
}
