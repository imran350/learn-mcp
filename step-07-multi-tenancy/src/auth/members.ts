import type { Role } from "../tenant/roles.ts";
import type { ToolContext } from "../tools/context.ts";
import { auth, storedRole } from "./index.ts";

/**
 * Inviting and removing people, for the member tools.
 *
 * Better Auth's organization plugin has endpoints for this, but they need a
 * signed-in browser, and a tool call only has the connector's token. So these
 * write the plugin's own tables through Better Auth's database adapter, by the
 * plugin's rules. The company is always the caller's own, from the tenant
 * context, and the tool must have checked that the caller is an admin.
 *
 * D1 runs Better Auth without transactions, so each function is written to be
 * safe to stop half-way and call again.
 */

type Caller = Pick<ToolContext, "orgId" | "userId">;

/** The plugin's own default. */
const INVITATION_HOURS = 48;
/** The plugin's own default limit for one company. */
const MAX_PENDING = 100;

export type InviteResult = { invited: true; expiresAt: Date } | { invited: false; problem: string };

/** Invites an email address, or renews its invitation. `email` must be lower case, as Better Auth stores it. */
export async function inviteMember(caller: Caller, email: string, role: Role): Promise<InviteResult> {
	const { adapter } = await auth.$context;
	const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
	if (user && (await storedRole(user.id, caller.orgId)) !== undefined) {
		return { invited: false, problem: "That person is already in this company. Use list_company_members to see their role." };
	}

	const now = new Date();
	const expiresAt = new Date(now.getTime() + INVITATION_HOURS * 3_600_000);
	const pending = { field: "status", value: "pending" };
	const inCompany = { field: "organizationId", value: caller.orgId };
	const renewed = await adapter.updateMany({
		model: "invitation",
		where: [inCompany, { field: "email", value: email }, pending],
		update: { role, expiresAt, inviterId: caller.userId },
	});
	if (renewed > 0) return { invited: true, expiresAt };

	const waiting = await adapter.count({ model: "invitation", where: [inCompany, pending, { field: "expiresAt", operator: "gt", value: now }] });
	if (waiting >= MAX_PENDING) {
		return { invited: false, problem: `This company already has ${MAX_PENDING} invitations waiting. Wait for some to be accepted or to expire.` };
	}
	await adapter.create({
		model: "invitation",
		data: { organizationId: caller.orgId, email, role, status: "pending", expiresAt, createdAt: now, inviterId: caller.userId },
	});
	return { invited: true, expiresAt };
}

/** What removing an email address from the company changed. Both can be false: nobody here had it. */
export interface RemoveResult {
	removed: boolean;
	invitationCancelled: boolean;
}

/**
 * Removes a person from the caller's company, with every way back in:
 *
 * 1. the membership, first. Every request checks it, so access stops here;
 * 2. invitations to them that are still waiting;
 * 3. their refresh tokens, stored access tokens and consent for this company, so
 *    nothing of the old connection is left if they are ever invited again.
 *
 * Tokens are deleted, not marked as revoked. Better Auth takes a revoked token
 * that is used again as stolen, and then cancels everything that person has in
 * that app, including their connections to other companies.
 *
 * Steps 2 and 3 run even when there is no membership, so calling this again
 * finishes a removal that stopped half-way.
 */
export async function removeMember(caller: Caller, email: string): Promise<RemoveResult> {
	const { adapter } = await auth.$context;
	const inCompany = { field: "organizationId", value: caller.orgId };
	const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });

	const removed = user ? await adapter.deleteMany({ model: "member", where: [inCompany, { field: "userId", value: user.id }] }) : 0;
	const cancelled = await adapter.updateMany({
		model: "invitation",
		where: [inCompany, { field: "email", value: email }, { field: "status", value: "pending" }],
		update: { status: "canceled" },
	});
	if (user) {
		// Better Auth's referenceId is the company the connection was made for.
		const connection = [
			{ field: "userId", value: user.id },
			{ field: "referenceId", value: caller.orgId },
		];
		for (const model of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) await adapter.deleteMany({ model, where: connection });
	}
	return { removed: removed > 0, invitationCancelled: cancelled > 0 };
}
