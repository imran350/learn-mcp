import { type ForCaller, forTenant } from "../db/client.ts";
import type { TenantContext } from "../tenant/context.ts";

/**
 * What a tool is given: who is calling, and a way to reach their company's
 * data. The tier and the binding are left out, so a tool can't behave
 * differently for an enterprise company, or show anyone which tier they are on.
 */
export interface ToolContext extends Pick<TenantContext, "orgId" | "userId" | "role" | "clientId" | "requestId"> {
	/** Runs queries for the caller's company, in whichever database holds its data. */
	readonly forTenant: ForCaller;
}

export function toolContext(ctx: TenantContext): ToolContext {
	// Each field is named, so one added to the tenant context later stays hidden until it is added here.
	const { orgId, userId, role, clientId, requestId } = ctx;
	return Object.freeze({ orgId, userId, role, clientId, requestId, forTenant: (run, options) => forTenant(ctx, run, options) } satisfies ToolContext);
}
