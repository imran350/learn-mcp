import type { JWTPayload } from "jose";
import { z } from "zod";
import { auth } from "../auth/index.ts";
import { ORG_CLAIM } from "../auth/options.ts";
import { readRoute } from "../db/client.ts";
import { errorCode } from "../error-code.ts";
import { DEDICATED_BINDINGS, TIERS, type TenantRoute } from "./route.ts";

/**
 * THE TENANT CONTEXT: who is calling, for which company, and what they may do.
 * index.ts resolves it once per request, after requireMcpAuth has verified the
 * token's signature, issuer, audience, expiry and scope. Every tool gets it from
 * there, and so must any resource or prompt added later.
 *
 * - orgId comes only from the token's `org_id` claim: the company the user chose
 *   when they connected. A token speaks for one company for its whole life, so
 *   working in another company means connecting again.
 * - userId comes from the token's `sub` claim.
 * - role is NOT in the token. It is read from D1's `member` table on every
 *   request, so removing or demoting someone takes effect on their next call.
 * - tier and binding say which database holds the company's data. They are read
 *   from the shared Neon database on every request too, never cached. Only the
 *   database layer may look at them: tools get a ToolContext, without them.
 *
 * Membership decides which company's data a call may touch. The role decides
 * what the call may do there.
 */

export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

const tenantContextSchema = z
	.strictObject({
		orgId: z.string().min(1),
		userId: z.string().min(1),
		role: z.enum(ROLES),
		tier: z.enum(TIERS),
		/** An enterprise company's Hyperdrive binding. Empty on the shared tier. */
		binding: z.enum(DEDICATED_BINDINGS).nullable(),
		/** The AI app the user connected (the token's `azp`), for the log. */
		clientId: z.string().min(1),
		/** Made by this server for this request, to tie its log lines together. Not create_order's requestId. */
		requestId: z.string().min(1),
	})
	.refine((ctx) => (ctx.tier === "enterprise") === (ctx.binding !== null), "Only an enterprise company has a binding.")
	// Freezes the object too, so nothing can change the company half-way through.
	.readonly();
export type TenantContext = z.infer<typeof tenantContextSchema>;

/** Why a verified token still can't use the server. */
export interface TenantRejection {
	/** 403: this person may not. 503: we can't tell which database to use, so nobody may. */
	status: 403 | 503;
	code: "no_company" | "not_a_member" | "no_role" | "tier_lookup_failed" | "unknown_route";
	/** What went wrong underneath, as a code only (src/error-code.ts). */
	cause?: string;
	/** For the user. */
	message: string;
	/** For the log. The IDs are from the verified token, and may be missing. */
	who: { orgId?: string; userId?: string; clientId: string; requestId: string };
}

/**
 * Better Auth's organization plugin stores roles as text, possibly several
 * separated by commas. This server has two: admin and member. The plugin's own
 * default creator role, owner, counts as admin; anything else is refused.
 */
export function toRole(stored: string): Role | undefined {
	const roles = new Set(stored.split(",").map((r) => r.trim()));
	if (roles.has("admin") || roles.has("owner")) return "admin";
	if (roles.has("member")) return "member";
	return undefined;
}

/** The user's current role in one company, read fresh from D1. */
async function currentRole(userId: string, orgId: string): Promise<string | undefined> {
	const { adapter } = await auth.$context;
	const membership = await adapter.findOne<{ role: string }>({
		model: "member",
		where: [
			{ field: "userId", value: userId },
			{ field: "organizationId", value: orgId },
		],
	});
	return membership?.role;
}

export async function resolveTenant(claims: JWTPayload): Promise<TenantContext | TenantRejection> {
	const userId = typeof claims.sub === "string" && claims.sub ? claims.sub : undefined;
	const claimed = claims[ORG_CLAIM];
	const orgId = typeof claimed === "string" && claimed ? claimed : undefined;
	const clientId = typeof claims.azp === "string" && claims.azp ? claims.azp : "unknown";
	const requestId = crypto.randomUUID();

	const who = { orgId, userId, clientId, requestId };
	const refuse = (code: TenantRejection["code"], message: string): TenantRejection => ({ status: 403, code, message, who });

	if (!userId || !orgId) {
		return refuse("no_company", "This connection isn't linked to a company. Disconnect Stockroom in your AI app and connect it again.");
	}

	const stored = await currentRole(userId, orgId);
	if (stored === undefined) {
		// The membership is gone: the user was removed from the company (or the
		// user or company was deleted) after this token was issued.
		return refuse(
			"not_a_member",
			"You are no longer a member of the company this connection is for. Ask its admin, or reconnect and choose another company.",
		);
	}

	const role = toRole(stored);
	if (!role) return refuse("no_role", "Your role in this company doesn't allow using Stockroom.");

	// After the membership check, so a removed person's call never reaches Neon.
	let route: TenantRoute | undefined;
	try {
		route = await readRoute({ orgId, requestId });
	} catch (error) {
		return {
			status: 503,
			code: "tier_lookup_failed",
			cause: errorCode(error),
			message: "Stockroom can't reach its database right now, so nothing was read or changed. Try again in a moment.",
			who,
		};
	}
	// Never "shared, then": that could save this company's order in the wrong database.
	if (!route) {
		return {
			status: 503,
			code: "unknown_route",
			message: "Stockroom isn't set up correctly for your company, so nothing was read or changed. Contact Stockroom's support.",
			who,
		};
	}

	return tenantContextSchema.parse({ orgId, userId, role, ...route, clientId, requestId });
}

/** Checked, not cast: a tool can never run with a missing or half-built context. */
export function parseTenantContext(value: unknown): TenantContext {
	return tenantContextSchema.parse(value);
}
