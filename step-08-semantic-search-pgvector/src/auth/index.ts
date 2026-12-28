import { betterAuth, type User } from "better-auth";
import { env } from "cloudflare:workers";
import { toRole } from "../tenant/roles.ts";
import { buildAuthOptions, type CompanyPolicy, INVITATIONS_PAGE, MCP_PATH } from "./options.ts";

/**
 * The Worker's one Better Auth instance.
 *
 * It is created once, when the isolate starts, like the MCP handler. It holds
 * configuration and the D1 binding, never request data: every request reads
 * the user, session and company from D1 or from its own token.
 */

/** One row of Better Auth's `member` table, as far as we need it. */
export interface Membership {
	organizationId: string;
	role: string;
}

/** Every company the user belongs to, read fresh from D1. */
export async function listMemberships(userId: string): Promise<Membership[]> {
	const { adapter } = await auth.$context;
	return adapter.findMany<Membership>({
		model: "member",
		where: [{ field: "userId", value: userId }],
	});
}

/** The user's role in one company as Better Auth stores it, or undefined if they aren't in it. Read fresh from D1. */
export async function storedRole(userId: string, orgId: string): Promise<string | undefined> {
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

/** The email the user signs in with. */
export async function emailOf(userId: string): Promise<string | undefined> {
	const { adapter } = await auth.$context;
	return (await adapter.findOne<{ email: string }>({ model: "user", where: [{ field: "id", value: userId }] }))?.email;
}

/** The user's companies with their names, for our pages and list_my_companies. */
export async function companiesOf(userId: string): Promise<{ id: string; name: string; role: string }[]> {
	const memberships = await listMemberships(userId);
	if (memberships.length === 0) return [];
	const { adapter } = await auth.$context;
	const orgs = await adapter.findMany<{ id: string; name: string }>({
		model: "organization",
		where: [{ field: "id", operator: "in", value: memberships.map((m) => m.organizationId) }],
	});
	const names = new Map(orgs.map((o) => [o.id, o.name]));
	return memberships.map((m) => ({ id: m.organizationId, name: names.get(m.organizationId) ?? m.organizationId, role: m.role }));
}

/**
 * Makes sure the user has at least one company. Normally the user-created hook
 * has already done this; running it again at sign-in heals an account whose
 * hook failed half-way (D1 runs Better Auth without transactions).
 */
async function ensurePersonalCompany(user: User): Promise<Membership[]> {
	const existing = await listMemberships(user.id);
	if (existing.length > 0) return existing;

	// Their first company still has this slug if another admin removed them from
	// it. Slugs are unique, so without a new one they could never connect again.
	const slug = `personal-${user.id.toLowerCase()}`;
	const { adapter } = await auth.$context;
	const taken = await adapter.findOne({ model: "organization", where: [{ field: "slug", value: slug }] });

	const label = user.name.trim() || user.email.split("@")[0] || "My";
	// No headers: this is a server action for `userId`, which the organization
	// plugin allows even though users can't create companies themselves.
	await auth.api.createOrganization({
		body: {
			name: `${label}'s company`,
			slug: taken ? `${slug}-${crypto.randomUUID().slice(0, 8)}` : slug,
			userId: user.id,
		},
	});
	return listMemberships(user.id);
}

function activeCompanyOf(session: Record<string, unknown>): string | undefined {
	const active = session.activeOrganizationId;
	return typeof active === "string" && active.length > 0 ? active : undefined;
}

const companies: CompanyPolicy = {
	async onUserCreated(user) {
		await ensurePersonalCompany(user);
	},

	async needsCompanyChoice({ user, session, isContinuation }) {
		const memberships = await ensurePersonalCompany(user);
		if (memberships.length <= 1) return false;
		// The user came back from /select-company. The client chose to send that
		// request, so check the session really holds one of their companies.
		const active = activeCompanyOf(session);
		if (isContinuation && memberships.some((m) => m.organizationId === active)) return false;
		return true;
	},

	async companyForConsent({ user, session }) {
		const memberships = await ensurePersonalCompany(user);
		const [only] = memberships;
		if (memberships.length === 1 && only) return only.organizationId;

		const active = activeCompanyOf(session);
		if (active && memberships.some((m) => m.organizationId === active)) return active;
		throw new Error("Choose which company this connection is for before giving consent.");
	},

	async isMember(userId, orgId) {
		return (await storedRole(userId, orgId)) !== undefined;
	},

	async invitationProblem({ userId, inviterId, orgId }) {
		if ((await storedRole(userId, orgId)) !== undefined) return "You are already in this company.";
		// Otherwise a removed admin could still let people in with an old invitation.
		if (toRole((await storedRole(inviterId, orgId)) ?? "") !== "admin") {
			return "This invitation is no longer valid, because the person who sent it is no longer an admin. Ask the company for a new one.";
		}
		return undefined;
	},
};

/**
 * Fail closed on a missing or weak secret. Without one, Better Auth falls back
 * to a public default secret and only refuses it when it detects production
 * through NODE_ENV, which a Worker doesn't reliably set. Anyone could then
 * forge its signed cookies and OAuth requests. Refusing to start means a
 * Worker deployed before its secret is set answers errors, never insecurely.
 */
function requireStrongSecret(secret: string | undefined): string {
	if (!secret || secret.length < 32 || secret.startsWith("better-auth-secret-")) {
		throw new Error(
			"BETTER_AUTH_SECRET is missing or too weak. Set a random value of at least 32 characters with `npx cf workers secrets update BETTER_AUTH_SECRET` (or in .dev.vars locally).",
		);
	}
	return secret;
}

/** The protected resource tokens must be made for: this Worker's /mcp URL. */
export const MCP_RESOURCE = new URL(MCP_PATH, env.BETTER_AUTH_URL).toString();

/** Where an invited person signs in and accepts. */
export const INVITATIONS_URL = new URL(INVITATIONS_PAGE, env.BETTER_AUTH_URL).toString();

export const auth = betterAuth(
	buildAuthOptions({
		baseURL: env.BETTER_AUTH_URL,
		secret: requireStrongSecret(env.BETTER_AUTH_SECRET),
		database: env.AUTH_DB,
		companies,
	}),
);

export type Auth = typeof auth;
