import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { auth, companiesOf } from "./auth/index.ts";
import { AUTH_BASE_PATH, SALES_SCOPE } from "./auth/options.ts";
import { toRole } from "./tenant/roles.ts";

/**
 * The three pages a person sees while Claude or ChatGPT connect:
 *
 *   /sign-in         sign in, or create an account (choice 1: email + password)
 *   /select-company  only when they belong to more than one company (choice 5)
 *   /consent         allow or deny this app access to their company's sales data
 *
 * Better Auth sends the browser to each page with a signed copy of the OAuth
 * request in the query string. Each page posts that signed query back as
 * `oauth_query`, so Better Auth can carry on where it left off and can tell
 * the request wasn't tampered with.
 *
 * A fourth page has nothing to do with connecting an app:
 *
 *   /invitations     sign in, then accept or decline invitations to a company
 *
 * They are plain server-rendered HTML with a few lines of script. React
 * widgets arrive in step 9.
 */

const SCOPE_TEXT: Record<string, string> = {
	openid: "Know who you are",
	profile: "See your name",
	offline_access: "Stay connected without signing in again every hour",
	[SALES_SCOPE]: "Read this company's sales data, create orders and, if you're an admin, change its settings and members",
};

/** Escapes text for HTML, so names and client details can't inject markup. */
function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/** The host of a URL, for display; undefined if it isn't a URL. */
function hostOf(value: string): string | undefined {
	try {
		return new URL(value).host || undefined;
	} catch {
		return undefined;
	}
}

/**
 * JSON to place inside a <script> tag. Browsers don't decode HTML entities
 * there, so instead of escapeHtml we escape `<` (and the two line separators
 * JavaScript dislikes), which stops the value closing the tag.
 */
function jsonForScript(value: unknown): string {
	return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

/**
 * Picks out the signed part of the page's query, the same way Better Auth's
 * browser client does: `sig`, the list of signed names (`ba_param`) and each
 * parameter that list names. Anything else in the URL is ignored.
 */
export function signedOAuthQuery(search: string): string | undefined {
	const params = new URLSearchParams(search);
	if (!params.has("sig")) return undefined;
	const signedNames = new Set(params.getAll("ba_param"));
	if (signedNames.size === 0) return undefined;
	const signed = new URLSearchParams();
	for (const [key, value] of params) {
		if (key === "sig" || key === "ba_param" || signedNames.has(key)) signed.append(key, value);
	}
	return signed.toString();
}

/**
 * The page's signed OAuth request, only if its signature and expiry check out
 * with our secret. Better Auth would reject a forged request when the page
 * posts it back anyway; checking first means we never render a sign-in or
 * consent page (with an app name, scopes or redirect) that Better Auth didn't
 * issue, which Better Auth's docs ask for before showing consent.
 */
async function verifiedOAuthQuery(request: Request): Promise<string | undefined> {
	const signed = signedOAuthQuery(new URL(request.url).search);
	if (!signed) return undefined;
	const { secret } = await auth.$context;
	return (await verifyOAuthQueryParams(signed, secret)) ? signed : undefined;
}

/**
 * Shared script: post JSON to an auth route, then follow the URL it returns.
 * With no URL and no OAuth request, as on /invitations, reload to show the change.
 */
const CLIENT_SCRIPT = `
const oauthQuery = JSON.parse(document.getElementById("oauth-query").textContent);
const errorBox = document.getElementById("error");
async function post(path, body) {
	errorBox.textContent = "";
	const res = await fetch(${JSON.stringify(AUTH_BASE_PATH)} + path, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "application/json" },
		credentials: "same-origin",
		body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		errorBox.textContent = data.message || data.error_description || "Something went wrong. Try again.";
		return;
	}
	if (data.url) window.location.assign(data.url);
	else if (!oauthQuery) window.location.reload();
}
for (const form of document.querySelectorAll("form[data-action]")) {
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		const fields = Object.fromEntries(new FormData(form));
		const extra = form.dataset.body ? JSON.parse(form.dataset.body) : {};
		post(form.dataset.action, { ...fields, ...extra });
	});
}
for (const button of document.querySelectorAll("button[data-action]")) {
	button.addEventListener("click", () => post(button.dataset.action, JSON.parse(button.dataset.body || "{}")));
}
`;

function page(title: string, body: string, oauthQuery: string | undefined, extraScript = ""): Response {
	// A fresh nonce per response: only our own inline script and style run.
	const nonce = crypto.randomUUID();
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Stockroom</title>
<style nonce="${nonce}">
	body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1d1d1f; }
	h1 { font-size: 1.4rem; } h2 { font-size: 1.05rem; margin-top: 2rem; }
	label { display: block; margin: .75rem 0 .25rem; }
	input { width: 100%; padding: .5rem; box-sizing: border-box; }
	button { margin-top: 1rem; padding: .5rem 1rem; }
	.muted { color: #6e6e73; } .warn { color: #8a4b00; background: #fff4e5; padding: .5rem .75rem; border-radius: 6px; } #error { color: #b3261e; min-height: 1.5em; }
	ul { padding-left: 1.2rem; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p id="error" role="alert"></p>
${body}
<script id="oauth-query" type="application/json">${jsonForScript(oauthQuery ?? null)}</script>
<script nonce="${nonce}">${CLIENT_SCRIPT}${extraScript}</script>
</body>
</html>`;

	return new Response(html, {
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			// Never cache: the page holds a signed, short-lived OAuth request.
			"Cache-Control": "no-store",
			// frame-ancestors 'none' stops another site framing the consent page
			// and tricking someone into clicking Allow (clickjacking).
			"Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
			"Referrer-Policy": "no-referrer",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function missingRequest(): Response {
	return page(
		"Start from your AI app",
		`<p>This page is part of connecting Stockroom to Claude or ChatGPT. Start by adding the connector in your app, and it will bring you here.</p>`,
		undefined,
	);
}

/** Sign in, or create an account (which also creates a personal company). */
const SIGN_IN_FORMS = `<form data-action="/sign-in/email">
	<label for="si-email">Email</label>
	<input id="si-email" name="email" type="email" autocomplete="email" required>
	<label for="si-password">Password</label>
	<input id="si-password" name="password" type="password" autocomplete="current-password" required>
	<button type="submit">Sign in</button>
</form>
<h2>New to Stockroom?</h2>
<form data-action="/sign-up/email">
	<label for="su-name">Name</label>
	<input id="su-name" name="name" autocomplete="name" required maxlength="100">
	<label for="su-email">Email</label>
	<input id="su-email" name="email" type="email" autocomplete="email" required>
	<label for="su-password">Password (12 characters or more)</label>
	<input id="su-password" name="password" type="password" autocomplete="new-password" required minlength="12">
	<button type="submit">Create account</button>
</form>
<p class="muted">A new account gets its own company, with you as its admin.</p>`;

/** /sign-in: the first page after an app asks to connect. */
export async function renderSignIn(request: Request): Promise<Response> {
	const oauthQuery = await verifiedOAuthQuery(request);
	if (!oauthQuery) return missingRequest();

	return page("Sign in to Stockroom", SIGN_IN_FORMS, oauthQuery);
}

/** What the invitations page shows about one invitation. */
interface WaitingInvitation {
	id: string;
	company: string;
	role: string;
	invitedBy: string;
	expiresAt: Date;
}

/** Invitations to this address that can still be accepted. Only call it with a verified address. */
async function waitingInvitations(email: string): Promise<WaitingInvitation[]> {
	const { adapter } = await auth.$context;
	const rows = await adapter.findMany<{ id: string; organizationId: string; role: string; inviterId: string; expiresAt: Date | string }>({
		model: "invitation",
		where: [
			{ field: "email", value: email },
			{ field: "status", value: "pending" },
			{ field: "expiresAt", operator: "gt", value: new Date() },
		],
	});
	const named = async (model: string, ids: string[]) => {
		const found = ids.length ? await adapter.findMany<{ id: string; name: string }>({ model, where: [{ field: "id", operator: "in", value: ids }] }) : [];
		return new Map(found.map((r) => [r.id, r.name]));
	};
	const [companies, people] = await Promise.all([named("organization", rows.map((r) => r.organizationId)), named("user", rows.map((r) => r.inviterId))]);
	return rows.map((r) => ({
		id: r.id,
		company: companies.get(r.organizationId) ?? "A company",
		role: toRole(r.role) ?? "member",
		invitedBy: people.get(r.inviterId) ?? "Someone",
		expiresAt: new Date(r.expiresAt),
	}));
}

/**
 * /invitations: an invited person signs in here and accepts or declines.
 *
 * The address carries no secret, so an admin can send it in any way. What
 * counts is who signs in: the page lists only invitations to that person's
 * verified email. The buttons call Better Auth's own routes, which check the
 * session, the address, that it is verified, and the invitation all over again.
 */
export async function renderInvitations(request: Request): Promise<Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		return page("Your invitations", `<p>Sign in with the email address that was invited, or create an account with it.</p>\n${SIGN_IN_FORMS}`, undefined);
	}

	const { email, emailVerified, id } = session.user;
	const signedIn = `<p>Signed in as <strong>${escapeHtml(email)}</strong>. <button data-action="/sign-out">Sign out</button></p>`;
	if (!emailVerified) {
		// Says nothing about whether an invitation exists: this person hasn't
		// shown yet that the address is theirs.
		return page(
			"Verify your email first",
			`${signedIn}
<p class="warn">This email address isn't verified, so it can't be used to accept invitations yet.</p>
<p>Stockroom doesn't send emails. Ask Stockroom's support to verify the address, then open this page again.</p>`,
			undefined,
		);
	}

	const [invitations, companies] = await Promise.all([waitingInvitations(email), companiesOf(id)]);
	const cards = invitations.map((i) => {
		const body = escapeHtml(JSON.stringify({ invitationId: i.id }));
		return `<section>
	<h2>${escapeHtml(i.company)}</h2>
	<p>${escapeHtml(i.invitedBy)} invited you as ${i.role === "admin" ? "an admin" : "a member"}. <span class="muted">Until ${i.expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC.</span></p>
	<button data-action="/organization/accept-invitation" data-body="${body}">Accept</button>
	<button data-action="/organization/reject-invitation" data-body="${body}">Decline</button>
</section>`;
	});
	const memberOf = companies.map((c) => `<li>${escapeHtml(c.name)} <span class="muted">(${toRole(c.role) ?? "no access"})</span></li>`);
	return page(
		"Your invitations",
		`${signedIn}
${cards.length > 0 ? cards.join("\n") : "<p>No invitations are waiting for you.</p>"}
<h2>Your companies</h2>
<ul>
${memberOf.join("\n")}
</ul>
<p class="muted">To work in a company you just joined, connect Stockroom again in your AI app and choose it.</p>`,
		undefined,
	);
}

/** /select-company: shown only when the user belongs to more than one company. */
export async function renderSelectCompany(request: Request): Promise<Response> {
	const oauthQuery = await verifiedOAuthQuery(request);
	if (!oauthQuery) return missingRequest();
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) return missingRequest();

	const companies = await companiesOf(session.user.id);
	const options = companies
		.map(
			(c, i) => `<label><input type="radio" name="organizationId" value="${escapeHtml(c.id)}"${i === 0 ? " checked" : ""}> ${escapeHtml(c.name)} <span class="muted">(${escapeHtml(c.role)})</span></label>`,
		)
		.join("\n");

	// Two calls: make the choice the session's active company, then tell
	// Better Auth to continue. It re-checks the choice (isContinuation) before
	// moving on to consent.
	const script = `
document.getElementById("pick").addEventListener("submit", async (event) => {
	event.preventDefault();
	const organizationId = new FormData(event.target).get("organizationId");
	const res = await fetch(${JSON.stringify(`${AUTH_BASE_PATH}/organization/set-active`)}, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		credentials: "same-origin",
		body: JSON.stringify({ organizationId }),
	});
	if (!res.ok) { errorBox.textContent = "Could not choose that company. Try again."; return; }
	post("/oauth2/continue", { postLogin: true });
});`;

	return page(
		"Which company is this for?",
		`<p>You belong to more than one company. The app you're connecting will only see data from the one you choose.</p>
<form id="pick">
${options}
<button type="submit">Continue</button>
</form>`,
		oauthQuery,
		script,
	);
}

/** /consent: what the app is asking for, for which company, with Allow and Deny. */
export async function renderConsent(request: Request): Promise<Response> {
	const oauthQuery = await verifiedOAuthQuery(request);
	if (!oauthQuery) return missingRequest();
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) return missingRequest();

	// Read everything shown from the verified, signed request, not the raw URL.
	const request_ = new URLSearchParams(oauthQuery);
	const clientId = request_.get("client_id") ?? "";
	const { adapter } = await auth.$context;
	const client = await adapter.findOne<{ name?: string | null; clientDiscoveryId?: string | null }>({
		model: "oauthClient",
		where: [{ field: "clientId", value: clientId }],
	});
	if (!client) return missingRequest();
	const appName = client.name || "An app";

	const companies = await companiesOf(session.user.id);
	const active = (session.session as Record<string, unknown>).activeOrganizationId;
	const company = companies.length === 1 ? companies[0] : companies.find((c) => c.id === active);

	const scopes = (request_.get("scope") ?? "").split(" ").filter(Boolean);
	const scopeList = scopes.map((s) => `<li>${escapeHtml(SCOPE_TEXT[s] ?? s)}</li>`).join("\n");

	// Who vouches for the app's name? A CIMD client's ID is the HTTPS address
	// of its own metadata document, so its host (chatgpt.com, claude.ai) is
	// proof of who it is. A DCR client registered itself: its name is whatever
	// it typed, so we say so plainly. Showing where the code will be sent is
	// what lets a person spot an app called "Claude" that sends them elsewhere.
	const verifiedHost = client.clientDiscoveryId === "cimd" ? hostOf(clientId) : undefined;
	const redirectHost = hostOf(request_.get("redirect_uri") ?? "");
	const identity = verifiedHost
		? `<p class="muted">Verified: this app's details are published at <strong>${escapeHtml(verifiedHost)}</strong>.</p>`
		: `<p class="warn">Unverified app: it registered itself, so its name could be anything. Only allow it if you just added Stockroom in your AI app yourself.</p>`;

	return page(
		"Allow access?",
		`<p><strong>${escapeHtml(appName)}</strong> wants to connect to Stockroom as <strong>${escapeHtml(session.user.email)}</strong>${
			company ? ` for <strong>${escapeHtml(company.name)}</strong>` : ""
		}. It will be able to:</p>
<ul>
${scopeList}
</ul>
${identity}
<p class="muted">If you allow, you'll be sent back to <strong>${escapeHtml(redirectHost ?? "the app")}</strong>. You can disconnect it at any time from your AI app's connector settings.</p>
<button data-action="/oauth2/consent" data-body='{"accept":true}'>Allow</button>
<button data-action="/oauth2/consent" data-body='{"accept":false}'>Deny</button>`,
		oauthQuery,
	);
}
