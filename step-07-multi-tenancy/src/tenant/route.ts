import { z } from "zod";

/**
 * A company's ROUTE: its tier, and which dedicated database it has, if any.
 * It comes from the `tenants` table in the shared database (0010).
 *
 * This file has no Worker or Node imports, so the Worker (src/tenant/context.ts)
 * and the operator scripts (scripts/) read a row by exactly the same rules.
 */

export const TIERS = ["shared", "enterprise"] as const;
export type Tier = (typeof TIERS)[number];

/** The Hyperdrive binding of the database that shared-tier companies use. */
export const SHARED_BINDING = "HYPERDRIVE";

/**
 * The bindings of dedicated databases, one per enterprise company. A new one
 * also needs an entry in cloudflare.config.ts and scripts/tenant-databases.ts;
 * the typecheck fails until it has both.
 */
export const DEDICATED_BINDINGS = ["HYPERDRIVE_ENTERPRISE"] as const;
export type DedicatedBinding = (typeof DEDICATED_BINDINGS)[number];
export type DatabaseBinding = typeof SHARED_BINDING | DedicatedBinding;

const routeSchema = z.discriminatedUnion("tier", [
	z.strictObject({ tier: z.literal("shared"), binding: z.null() }),
	z.strictObject({ tier: z.literal("enterprise"), binding: z.enum(DEDICATED_BINDINGS) }),
]);
export type TenantRoute = z.infer<typeof routeSchema>;

/** One company's row. $1 is the company, and the policies need it set for the transaction too. */
export const ROUTE_SQL = "SELECT tier, binding FROM public.tenants WHERE org_id = $1";

/**
 * Reads the query's result. No row means the shared tier. A row this code
 * doesn't understand gives undefined, and the caller must then refuse: guessing
 * "shared" could save an enterprise company's order in the wrong database.
 */
export function parseRoute(rows: readonly unknown[]): TenantRoute | undefined {
	if (rows.length === 0) return { tier: "shared", binding: null };
	return rows.length === 1 ? routeSchema.safeParse(rows[0]).data : undefined;
}

/** The binding a route leads to. Throws for anything that isn't a known route, never falls back. */
export function bindingFor(route: { tier: Tier; binding: DedicatedBinding | null }): DatabaseBinding {
	const known = routeSchema.safeParse({ tier: route.tier, binding: route.binding }).data;
	if (!known) throw new Error("This company has no known database route.");
	return known.tier === "enterprise" ? known.binding : SHARED_BINDING;
}
