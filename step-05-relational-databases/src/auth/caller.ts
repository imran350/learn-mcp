import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { auth } from "./index.ts";
import { ORG_CLAIM } from "./options.ts";

/**
 * Who is calling /mcp, worked out once per request after requireMcpAuth has
 * verified the token's signature, issuer, audience, expiry and scope.
 *
 * - userId comes from the token's `sub` claim.
 * - orgId comes from the token's `org_id` claim: the company the user chose
 *   when they connected. It is never read from a tool argument.
 * - role is NOT in the token. It is looked up in D1's `member` table on every
 *   request, so removing or demoting someone takes effect on their next call,
 *   not when their token expires.
 */

export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const callerSchema = z.object({
	userId: z.string().min(1),
	orgId: z.string().min(1),
	role: z.enum(ROLES),
	/** The AI app the user connected (the token's `azp`), for logs. */
	clientId: z.string().min(1),
});
export type Caller = z.infer<typeof callerSchema>;

/** Why a verified token still can't use the server. */
export type CallerRejection = { status: 403; message: string };

/**
 * Better Auth's organization plugin stores roles as text, possibly several
 * separated by commas. This step has two: admin and member. The plugin's own
 * default creator role, owner, counts as admin; anything else is refused.
 */
export function toRole(stored: string): Role | undefined {
	const roles = new Set(stored.split(",").map((r) => r.trim()));
	if (roles.has("admin") || roles.has("owner")) return "admin";
	if (roles.has("member")) return "member";
	return undefined;
}

/** The caller's current role in one company, read fresh from D1. */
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

export async function resolveCaller(claims: JWTPayload): Promise<Caller | CallerRejection> {
	const userId = typeof claims.sub === "string" ? claims.sub : undefined;
	const orgId = typeof claims[ORG_CLAIM] === "string" ? claims[ORG_CLAIM] : undefined;
	const clientId = typeof claims.azp === "string" ? claims.azp : "unknown";

	if (!userId || !orgId) {
		return {
			status: 403,
			message: "This connection isn't linked to a company. Disconnect Stockroom in your AI app and connect it again.",
		};
	}

	const stored = await currentRole(userId, orgId);
	if (stored === undefined) {
		// The membership is gone: the user was removed from the company (or the
		// user or company was deleted) after this token was issued.
		return {
			status: 403,
			message: "You are no longer a member of the company this connection is for. Ask its admin, or reconnect and choose another company.",
		};
	}

	const role = toRole(stored);
	if (!role) {
		return { status: 403, message: "Your role in this company doesn't allow using Stockroom." };
	}

	return { userId, orgId, role, clientId };
}

/**
 * True only for an OAuth access token (`typ: at+jwt`, RFC 9068). We sign other
 * JWTs with the same keys (ID tokens). Their audience already keeps them out
 * of /mcp, but checking the type means /mcp never relies on that alone.
 */
export function isAccessToken(token: string): boolean {
	const [header] = token.split(".");
	if (!header) return false;
	try {
		const decoded = JSON.parse(atob(header.replace(/-/g, "+").replace(/_/g, "/"))) as { typ?: unknown };
		return typeof decoded.typ === "string" && decoded.typ.toLowerCase() === "at+jwt";
	} catch {
		return false;
	}
}

/** The 401 for a token that verified but isn't an access token. */
export function notAnAccessTokenResponse(resource: string): Response {
	const url = new URL(resource);
	const metadata = `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32_000, message: "This token is not an access token." }, id: null },
		{
			status: 401,
			headers: {
				"WWW-Authenticate": `Bearer error="invalid_token", error_description="not an access token", resource_metadata="${metadata}"`,
			},
		},
	);
}

/** A JSON-RPC error with an HTTP status, the same shape requireMcpAuth uses. */
export function rejectionResponse(rejection: CallerRejection): Response {
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32_003, message: rejection.message }, id: null },
		{ status: rejection.status },
	);
}

/** Packs the caller into the MCP SDK's AuthInfo, which reaches the server factory. */
export function toAuthInfo(token: string, claims: JWTPayload, caller: Caller, resource: string): AuthInfo {
	const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
	return {
		token,
		clientId: caller.clientId,
		scopes,
		expiresAt: claims.exp,
		resource: new URL(resource),
		extra: { caller },
	};
}

/**
 * Reads the caller back out inside the server factory. Parsed, not cast: if
 * /mcp were ever reached without the auth wrapper, this fails loudly instead
 * of letting a tool run with no identity.
 */
export function callerFromAuthInfo(authInfo: AuthInfo | undefined): Caller {
	return callerSchema.parse(authInfo?.extra?.caller);
}
