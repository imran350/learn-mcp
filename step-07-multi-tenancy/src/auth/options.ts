import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthOptions, Session, User } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";

/**
 * Better Auth's configuration, in one place for two callers:
 * - the Worker (src/auth/index.ts), with the real D1 binding and secrets, and
 * - the Better Auth CLI (auth.cli.ts), which runs in Node only to read the
 *   plugin list and write the D1 schema.
 *
 * Nothing here imports `cloudflare:workers`, so Node can load it.
 */

/** The one scope our tools need: reading this company's sales data and creating orders. */
export const SALES_SCOPE = "sales";

/**
 * Scopes clients may ask for. `openid` and `profile` say who signed in,
 * `offline_access` lets Claude and ChatGPT refresh the token instead of making
 * the user sign in every hour, and `sales` is the access to our tools.
 */
export const OAUTH_SCOPES = ["openid", "profile", "offline_access", SALES_SCOPE];

/** Better Auth's routes live under this path on the Worker. */
export const AUTH_BASE_PATH = "/api/auth";

/** Our own pages, rendered by src/pages.ts. */
export const SIGN_IN_PAGE = "/sign-in";
export const SELECT_COMPANY_PAGE = "/select-company";
export const CONSENT_PAGE = "/consent";
export const INVITATIONS_PAGE = "/invitations";

/** The MCP endpoint, the one "protected resource" tokens are made for. */
export const MCP_PATH = "/mcp";

/** The access-token claim that carries the company chosen at sign-in. */
export const ORG_CLAIM = "org_id";

/**
 * The organization plugin's routes that are switched off. Our pages use only
 * set-active, accept-invitation and reject-invitation. Everything else goes
 * through our tools, so there is one set of rules, not two. For example, "leave"
 * would keep the person's tokens, and through "update-member-role" an admin
 * could become an owner and delete the company, leaving its sales behind.
 * test/members.test.ts fails if an upgrade adds a route that is on neither list.
 */
export const DISABLED_COMPANY_ROUTES = [
	"cancel-invitation",
	"check-slug",
	"create",
	"delete",
	"get-active-member",
	"get-active-member-role",
	"get-full-organization",
	"get-invitation",
	"get-organization",
	"has-permission",
	"invite-member",
	"leave",
	"list",
	"list-invitations",
	"list-members",
	"list-user-invitations",
	"remove-member",
	"update",
	"update-member-role",
].map((name) => `/organization/${name}`);

type SessionLike = Session & Record<string, unknown>;
type UserLike = User & Record<string, unknown>;

/**
 * How the Worker answers "which company?" during sign-in. The CLI passes a stub,
 * because generating the schema never signs anyone in.
 */
export interface CompanyPolicy {
	/** Runs once, after a new user row is written: create their personal company. */
	onUserCreated(user: User): Promise<void>;
	/** True when the user must pick a company before consent (more than one). */
	needsCompanyChoice(input: { user: UserLike; session: SessionLike; isContinuation: boolean }): Promise<boolean>;
	/** The company this connection is for. Its ID becomes the token's org_id. */
	companyForConsent(input: { user: UserLike; session: SessionLike }): Promise<string>;
	/** True while the user belongs to the company. Checked whenever a token is made. */
	isMember(userId: string, orgId: string): Promise<boolean>;
	/** Why this invitation can't be accepted any more, or undefined if it can. */
	invitationProblem(input: { userId: string; inviterId: string; orgId: string }): Promise<string | undefined>;
}

export interface AuthSetup {
	/** The Worker's public origin, such as https://learn-mcp-step-07.<you>.workers.dev. */
	baseURL: string;
	/** Signs cookies, the signed OAuth query and encrypted values. */
	secret: string;
	/** The D1 binding. Omitted by the CLI, which only needs the schema. */
	database?: BetterAuthOptions["database"];
	companies: CompanyPolicy;
}

export function buildAuthOptions(setup: AuthSetup) {
	const resource = new URL(MCP_PATH, setup.baseURL).toString();

	return {
		appName: "Stockroom",
		baseURL: setup.baseURL,
		basePath: AUTH_BASE_PATH,
		secret: setup.secret,
		// Better Auth recognises a D1 binding and uses its built-in D1 dialect.
		database: setup.database,
		// Only our own origin may post to the auth routes (CSRF protection).
		trustedOrigins: [setup.baseURL],
		// Don't send anonymous usage data to Better Auth's servers.
		telemetry: { enabled: false },

		// Choice 1: sign in with email and password. No email service yet, so
		// addresses aren't verified; don't rely on email as proof of identity.
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 12,
		},

		// Each isolate has its own memory, so in-memory rate limits would be per
		// copy of the Worker. Counting in D1 makes the limit shared.
		rateLimit: {
			enabled: true,
			storage: "database",
		},
		// Rate limits are counted per IP address. Better Auth reads
		// X-Forwarded-For by default, which any caller can set to dodge the
		// limits. On Cloudflare, CF-Connecting-IP is set by Cloudflare's edge
		// and can't be faked from outside, so trust only that header.
		advanced: {
			ipAddress: {
				ipAddressHeaders: ["cf-connecting-ip"],
			},
		},

		// The jwt() plugin's /token route hands out session JWTs, which share
		// the access tokens' signing key. Turning it off means a session JWT can
		// never be passed off as an access token.
		disabledPaths: ["/token", ...DISABLED_COMPANY_ROUTES],

		databaseHooks: {
			user: {
				create: {
					after: async (user: User) => {
						await setup.companies.onUserCreated(user);
					},
				},
			},
		},

		plugins: [
			// Signing keys and the /jwks endpoint for access tokens. The header
			// option stops it adding a session JWT to every response.
			jwt({ disableSettingJwtHeader: true }),

			// Companies (tenants), members and roles. A new user's personal
			// company makes them its admin; users can't create more companies
			// themselves (the server still can, for the personal one).
			organization({
				creatorRole: "admin",
				allowUserToCreateOrganization: false,
				// Anyone can sign up with an address that isn't theirs, so matching
				// the invited email proves nothing until that email is verified.
				// Better Auth's default doesn't ask for that with IDs like ours.
				requireEmailVerificationOnInvitation: true,
				organizationHooks: {
					// Rights can change between inviting and accepting: look again.
					beforeAcceptInvitation: async ({ invitation, user }) => {
						const problem = await setup.companies.invitationProblem({
							userId: user.id,
							inviterId: invitation.inviterId,
							orgId: invitation.organizationId,
						});
						if (problem) throw new APIError("FORBIDDEN", { message: problem });
					},
				},
			}),

			// The OAuth 2.1 authorization server for our MCP server. It is built
			// on oauthProvider(), so we don't add that plugin as well.
			mcp({
				// Tokens are audience-bound to this URL, and it is published in
				// /.well-known/oauth-protected-resource.
				resource,
				loginPage: SIGN_IN_PAGE,
				consentPage: CONSENT_PAGE,
				// One sales scope, plus the identity and refresh scopes.
				scopes: OAUTH_SCOPES,
				// Only sign-in on behalf of a person, and refresh. No
				// client_credentials: Claude doesn't use machine-only tokens.
				grantTypes: ["authorization_code", "refresh_token"],

				// Choice 2: Dynamic Client Registration stays on as the fallback
				// the spec still allows. It is anonymous by nature, so registered
				// clients get only our own scopes, never anything wider.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultScopes: OAUTH_SCOPES,
				clientRegistrationAllowedScopes: OAUTH_SCOPES,
				// Some clients omit application_type; work it out from their
				// redirect URIs, as Better Auth's MCP docs recommend.
				clientRegistrationDefaultApplicationType: "infer",

				// Choice 5: after sign-in and before consent, ask which company
				// this connection is for, but only when there is a choice.
				postLogin: {
					page: SELECT_COMPANY_PAGE,
					shouldRedirect: (input) => setup.companies.needsCompanyChoice(input),
					// Consent is remembered per company, so connecting for a
					// second company asks again.
					consentReferenceId: (input) => setup.companies.companyForConsent(input),
				},

				// The chosen company goes into the access token. Prompt 5 reads it
				// from the verified token; no tool ever takes it as input. The role
				// is NOT put here: it is looked up on every request instead.
				//
				// This runs for every new token, also when one is refreshed. Someone
				// who was removed gets none, even if they were half-way through.
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!referenceId) return {};
					if (!user || !(await setup.companies.isMember(user.id, referenceId))) {
						throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "You are no longer a member of this company." });
					}
					return { [ORG_CLAIM]: referenceId };
				},
			}),

			// Choice 3: Client ID Metadata Documents, the spec's preferred way
			// for Claude and ChatGPT to identify themselves, with our Workers
			// fetcher (src/auth/cimd-fetch.ts).
			cimd({
				fetchClientMetadataResource,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	} satisfies BetterAuthOptions;
}
