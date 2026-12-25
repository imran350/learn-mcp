import { z } from "zod";
import type { TenantContext } from "./context.ts";

/**
 * Tenant-scoped names. Every KV key, Durable Object name, cache entry and
 * company in a log line starts with the company, built here and nowhere else,
 * so no code path can forget it or spell it slightly differently.
 *
 * Each helper takes the tenant context, whose IDs come from the verified token.
 * Never pass one an ID from tool input.
 */

// Better Auth IDs are letters, digits, `_` and `-`. Refusing anything else (a
// `:` above all) means one ID or key part can never be crafted to reach into
// another company's names.
const SAFE_PART = /^[A-Za-z0-9_-]{1,128}$/;

function safe(what: string, value: string): string {
	// The value isn't in the message: it could be data, and errors get logged.
	if (!SAFE_PART.test(value)) throw new Error(`Refusing to build a tenant name from an unexpected ${what}.`);
	return value;
}

/** `org:<orgId>`: the company, and the start of every other name. */
export function tenantName(ctx: Pick<TenantContext, "orgId">): string {
	return `org:${safe("company ID", ctx.orgId)}`;
}

/** A KV or cache key inside one company: `org:<orgId>:settings`. */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
	// The type asks for a part, but a spread array could still be empty.
	if (parts.length === 0) throw new Error("A tenant key needs at least one part after the company.");
	return [tenantName(ctx), ...parts.map((part) => safe("key part", part))].join(":");
}

/** The name of one user's Durable Object in one company: `org:<orgId>:user:<userId>`. */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
	return tenantKey(ctx, "user", safe("user ID", ctx.userId));
}

/**
 * Who background work is for. Every queue message, Workflow run, task and event
 * (steps 12 to 15) carries one.
 *
 * It has no role or tier on purpose. The work may run hours later, so its
 * handler must look both up again, not trust what was true when it was sent.
 */
export const tenantEnvelopeSchema = z.strictObject({
	orgId: z.string().regex(SAFE_PART),
	userId: z.string().regex(SAFE_PART),
	/** The request that started the work, to find its log lines. */
	requestId: z.string().regex(SAFE_PART),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function tenantEnvelope(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
	return tenantEnvelopeSchema.parse({ orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId });
}
