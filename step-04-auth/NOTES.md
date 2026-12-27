https://learn-mcp-step-04.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1.5 · at home 5.5 · total 7

# Step 04 notes: Auth with Better Auth and D1

## Client checks

- claude.ai: connected, signed in through the server's own sign-in and consent pages, and called `who_am_i`, `create_note`, `list_notes` and `list_company_members`. Screenshot: [claude.png](claude.png).
- Claude Desktop: connected and called `who_am_i`. No screenshot.
- ChatGPT (as a custom MCP server in ChatGPT Plugins): connected, signed in and called `who_am_i` and `list_notes`. Screenshot: [chatgpt.png](chatgpt.png).
- ChatGPT signed in with the same account as Claude, so these screenshots don't show isolation between two different people. The tests prove that instead (see Tenant isolation).
- Without signing in, the live server returns 401 on `/mcp` with a `WWW-Authenticate` header that points to its discovery document, and it serves the protected-resource metadata, auth-server metadata and JWKS.

## My decisions

- **Email and password sign-in** (minimum 12 characters). It needs no third-party OAuth app to set up, and Better Auth's SSO plugin can be added later for enterprise clients.
- **Client ID Metadata Documents first, Dynamic Client Registration as a fallback.** The 2026-07-28 spec prefers CIMD. DCR stays on for clients that don't support CIMD yet, and it may only request our scopes. The consent page labels a DCR client "Unverified app" because it named itself.
- **Our own CIMD fetcher** (`src/auth/cimd-fetch.ts`). It allows only HTTPS on public host names, refuses IP literals, credentials and internal names, refuses redirects, passes `304 Not Modified` through, caps the body at 64 KiB and times out after 5 seconds. It's written for Workers, and `test/cimd-fetch.test.ts` tests it.
- **One `notes` scope** (plus `openid`, `profile` and `offline_access`). The server has one kind of data, so one scope keeps consent simple. Admin rights come from the company role, not from a scope.
- **A company picker only when it's needed.** On first sign-in each user gets a personal company where they're admin. The `/select-company` page appears only for a user who belongs to more than one company. Consent is remembered for each company, so choosing a different company asks for consent again.

## Tenant isolation

- The company (`orgId`) comes only from the `org_id` claim in the verified access token. It's chosen when the user connects, and no tool takes a company or user ID as input.
- The role is looked up in D1's `member` table on every request. A demotion takes effect on the next call, and a user removed from the company gets 403.
- Notes are stored under `org:<orgId>:user:<userId>:note:<noteId>`, built by `userPrefix()` in `src/tenant.ts`, and `list_notes` lists only that prefix.
- `list_company_members` is admin-only. A member gets a clear 403-style error.
- Tests that prove it:
  - `test/tenancy.test.ts`: one user can't list, read or delete another user's notes; the KV key layout is checked; notes are kept apart between two companies; a member gets 403 from the admin tool and a demoted admin is refused; the picker shows both companies and the token follows the choice; a user with one company skips the picker; consent is asked again for a different company.
  - `test/auth.test.ts`: a demotion is seen on the next call, a removed member gets 403, and no tool input has a company, user or tenant field.

## Security review

Found and fixed in prompt 8:

- **ID tokens were accepted as access tokens.** `/mcp` now accepts only tokens whose header type is `at+jwt`.
- **The sign-in, consent and picker pages trusted an unsigned query.** They now check Better Auth's signature on the OAuth query and show "Start from your AI app" when it's missing or forged.
- **The consent page didn't say who the app was or where it sends the user.** It now shows whether the app is verified (CIMD) or self-registered (DCR) and names the host the user will be sent back to.
- **The CIMD fetcher could reach internal host names.** It now refuses single-label names, `localhost` and internal suffixes such as `.local`, `.internal` and `.lan`.
- Covered by `test/security.test.ts` and `test/cimd-fetch.test.ts` (each redirect status 301, 302, 303, 307 and 308 refused; 304 passed through with `If-None-Match`).

Fixed earlier in this step:

- **Weak secret.** The server refuses to start if `BETTER_AUTH_SECRET` is missing, shorter than 32 characters or Better Auth's public default.
- **Spoofable client IP.** Rate limits trust only `CF-Connecting-IP`.

Checked and fine:

- **CORS.** A preflight to `/mcp` from another website gets 403, and a cross-site sign-in POST gets `INVALID_ORIGIN`.
- **Secrets.** No secret file is tracked, and git history holds only placeholders.

Known gaps, not fixed in this step:

- Email addresses aren't verified, so someone could sign up with an address they don't own.
- An access token stays valid for up to an hour after sign-out. Membership and role are still checked on every request.
- The browser version of the MCP Inspector can't read the discovery metadata, because it isn't served with CORS headers.
- The "Verified" consent path for a CIMD client isn't tested end to end.
- A "list changed" notification can reach listeners in other companies. It carries no data. It isn't fixed yet, and I'll revisit it when I reach step 15 (Events).

## Test results

- `npm test`: 5 test files, 64 passed, 1 skipped (the notification-listening test, skipped since step 03).
- The typecheck is clean.

Defence video: https://youtu.be/kgM6xYAUqwI

## Reflection
- What I learned: Company identity must come only from the verified token, never from tool input. Role is checked in the database on every request, so demotion works immediately.
- What was hard: Tenant isolation and the security review — ID tokens accepted as access tokens, unsigned OAuth queries, and the CIMD fetcher reaching internal names. Tests proved each fix.
- What I will learn next: Neon Postgres and schema design, so notes move from KV to a real relational database.

