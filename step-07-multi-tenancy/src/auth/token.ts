import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import type { ToolName } from "../call-log.ts";
import { parseTenantContext, type TenantContext, type TenantRejection } from "../tenant/context.ts";

/** The access token itself, and carrying what we learned from it into the MCP server. */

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
export function rejectionResponse(rejection: TenantRejection): Response {
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32_003, message: rejection.message }, id: null },
		{ status: rejection.status },
	);
}

/** What one request carries from index.ts into the MCP server built for it. */
export interface RequestScope {
	ctx: TenantContext;
	/** Each tool that ran, added as it starts, so index.ts can log the calls that never reached one. */
	ran: ToolName[];
}

/** Packs the scope into the MCP SDK's AuthInfo, which reaches the server factory. */
export function toAuthInfo(token: string, claims: JWTPayload, scope: RequestScope, resource: string): AuthInfo {
	const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
	return {
		token,
		clientId: scope.ctx.clientId,
		scopes,
		expiresAt: claims.exp,
		resource: new URL(resource),
		extra: { ...scope },
	};
}

/**
 * Reads the scope back out inside the server factory. If /mcp were ever reached
 * without the auth wrapper, this fails loudly instead of letting a tool run with
 * no company.
 */
export function scopeFromAuthInfo(authInfo: AuthInfo | undefined): RequestScope {
	const ran = authInfo?.extra?.ran;
	if (!Array.isArray(ran)) throw new Error("This request has no tenant context.");
	return { ctx: parseTenantContext(authInfo?.extra?.ctx), ran };
}
