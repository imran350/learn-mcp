import { betterAuth, type User } from "better-auth";
import { env } from "cloudflare:workers";
import { buildAuthOptions, type CompanyPolicy, MCP_PATH } from "./options.ts";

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

/**
 * Makes sure the user has at least one company. Normally the user-created hook
 * has already done this; running it again at sign-in heals an account whose
 * hook failed half-way (D1 runs Better Auth without transactions).
 */
async function ensurePersonalCompany(user: User): Promise<Membership[]> {
	const existing = await listMemberships(user.id);
	if (existing.length > 0) return existing;

	const label = user.name.trim() || user.email.split("@")[0] || "My";
	// No headers: this is a server action for `userId`, which the organization
	// plugin allows even though users can't create companies themselves.
	await auth.api.createOrganization({
		body: {
			name: `${label}'s company`,
			slug: `personal-${user.id.toLowerCase()}`,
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

export const auth = betterAuth(
	buildAuthOptions({
		baseURL: env.BETTER_AUTH_URL,
		secret: requireStrongSecret(env.BETTER_AUTH_SECRET),
		database: env.AUTH_DB,
		companies,
	}),
);

export type Auth = typeof auth;
