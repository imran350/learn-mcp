# Tenancy decision record

How Stockroom's sales server keeps its customer companies (tenants) apart, and why. Written on 25 December 2026, before any step 07 code, and updated as each instruction is built. Limits and prices were checked that day and can change.

**Status:** sections 1 to 3 are decided. Sections 4 and 5 are the plan for the step README's instructions 3 to 7. **Instructions 3, 4, 5, 7 and 8 are done**, so every item marked (3), (4), (5) or (8) is built, and [Test results](#test-results) has the attacks we tried. Instruction 6, single sign-on, is optional and isn't built. The server was deployed on 27 December 2026 and tested with two real sign-ups, one company on each tier: see [Live test](#live-test-27-december-2026).

## Decision

1. **Most companies share one database.** Every row carries its company's ID, and row-level security (RLS) in Postgres hides every other company's rows. This is the *shared* tier, as built in step 06.
2. **An enterprise company gets its own Neon database**, in its own Neon project. This is the *enterprise* tier.
3. **No schema per company.**
4. **The tools don't know about tiers.** One router picks the database, and both databases have the same tables, `org_id` columns and policies.

A company starts on the shared tier. It moves only for a reason we can write down: a contract that requires its own database, a region requirement, a size that would slow the others, or its own backup schedule. Stockroom's large retailer has the first reason.

## 1. The three models compared

| | Shared tables + RLS | Schema per company | Database or project per company |
| --- | --- | --- | --- |
| **Isolation** | Postgres filters every row by company. A forgotten `WHERE` still shows only the caller's rows. It depends on the company being set correctly and on a role that can't skip the policies. | A forgotten filter reads whichever schema the connection points to. | The strongest. Each company's rows are in a different database. It depends on connecting to the right one. |
| **Cost** | A few rows per extra company. | A set of tables per company, but still one database to pay for. | A database per company. On Neon an idle one costs almost nothing, because its compute stops, but each one needs its own setup. |
| **Migrations** | Once. | Once per company. With 800 companies, 800 runs. | Once per database, so it must be scripted or they drift apart. |
| **Noisy neighbours** | One company's heavy queries can slow the rest. | The same, and thousands of schemas also strain Postgres's own catalog. | With its own project, a busy company slows only itself. |
| **Backups** | A Neon restore rewinds the whole branch, so every company. To recover one company, restore to a separate branch and copy its rows back. | The same: a restore can't pick one schema. Exporting or deleting one company is simple. | Restore, export or delete one company without touching another. |
| **Compliance** | One region and one set of controls for everyone. | The same. | Its own region, access key and restore history. |

**Why not a database for everyone?** Neon's guide recommends a project per customer where possible, even over shared tables. We still start shared. Stockroom is signing many small distributors, and each dedicated database here needs its own Hyperdrive config, a binding in the Worker's config and a deploy. That is worth doing for one retailer, not for every small shop.

**Why not a schema per company?** It has the per-company migrations of separate databases, without their separate compute or restore. Neon doesn't generally recommend it for this kind of product.

### What the dedicated database doesn't change

- **RLS stays on.** If the router ever picks the wrong database, the policies still hide other companies' rows. RLS wouldn't stop that company's *own* new rows from being saved in the wrong place, so the router has its own tests in `test/tenant-routing.test.ts`.
- **Sign-in data stays shared.** The retailer's users, emails and membership are still in the server's one D1 database, and its tier is recorded in the shared Neon database. If its contract covers those too, it needs its own deployment, not only its own database.
- **Certifications don't come with it.** Neon lists SOC 2, HIPAA and IP allow lists on its Scale plan only, not on Free. A real contract that needs them needs a paid plan.

## 2. Where the enterprise database lives on Neon's Free plan

**Decision: a separate Neon project.**

| | Separate project | New branch in `learn-mcp` |
| --- | --- | --- |
| **Compute** | Its own 100 CU-hours a month | Shares `learn-mcp`'s 100. If one company uses them up, every branch is suspended, including the steps being graded |
| **Storage** | Its own 1 GB | 1 GB limit per branch |
| **Restore** | Separate. 6 hours of history | Separate per branch. 6 hours of history |
| **Region** | Chosen when the project is created, then fixed | Always `learn-mcp`'s region, Singapore |
| **Access** | Its own API key and its own owner role | The `learn-mcp` key can change both databases |
| **Projects used** | 1 more of 100 | None |
| **Branches used** | None of `learn-mcp`'s 10 | 8 of 10, and 9 during a test run. Step 08 would need 11 |

The branch would be quicker to make, but it shares the two things the retailer is asking to separate: compute and access.

**Also ruled out:** a second database on the existing `step-07` branch. It would share that branch's compute and roles, and a Neon restore rewinds every database on a branch together.

Neither option gives a real backup plan. Six hours of history is enough for this bootcamp, not for a paying client.

### What has to be done by hand

**For the separate project** (the choice). All four were done on 25 December 2026:

1. In the Neon console, create a new project in the same organization as `learn-mcp`. Choose **AWS Singapore** and **Postgres 18**, to match `learn-mcp`. The region can't be changed later.
2. In the organization's **Settings > API keys**, create a **project-scoped** key for the new project. A key from **Account settings** is the wrong kind: it opens every project you have.
3. Add the new project's ID and key to step 07's `.env.neon`, as `NEON_ENTERPRISE_PROJECT_ID` and `NEON_ENTERPRISE_API_KEY`. The values never go in a chat.
4. Once the branch exists and is migrated, run `npm run hyperdrive:create -- --database enterprise` in your own terminal, and give Claude only the ID it prints. The migrations must come first, because they make the role Hyperdrive signs in with.

Claude did the rest: the branch, the migrations, the Worker's config and the tests.

**Checked that day:** each key opens its own project and gets a 404 from the other. The two Hyperdrive configs point to different hosts, sign in as `stockroom_connector` and have query caching off.

**For a branch** it would have been only the Hyperdrive script, plus deleting graded steps' branches sooner.

### How it is set up

- The server uses a branch named `step-07` in the new project, and `production` stays empty, as in `learn-mcp`. The branch guard in `scripts/neon.ts` then works unchanged, and later steps can add their own branch.
- Tests and local development don't use the new project. They use a second database on the branch they already have, called `stockroom_enterprise`, so they need no extra branch.
- The dedicated database also holds the made-up `demo` company, because the migrations create it. RLS hides it from the retailer.

### Limits to watch

- **Neon branches:** `learn-mcp` has 7 of 10. Step 08 adds two and its test run a third, which reaches 10. Step 09 needs a graded step's branches deleted first.
- **Hyperdrive configs:** Cloudflare's free plan allows 10 per account. Step 06 has one, and each step from 07 needs two. Step 10 brings the total to 9, so step 11 needs graded ones deleted.

## 3. Where a company's tier is recorded

A `tenants` table in the **shared Neon database** (`db/migrations/0010_tenants.sql`): company ID, tier, and the name of its Hyperdrive binding. Two companies can't share a binding. The dedicated database has the same table, because it gets the same migrations, but the server never reads it there.

- **Read on every request, never cached.** Workers KV can be up to a minute out of date. That is fine for a currency setting. For a tier, it could save an order in the wrong database.
- **RLS applies to it too.** The Worker's role can read only the caller's own row, and can't change it.
- **Only an operator script changes a tier**, never a tool: `npm run tenant:set-tier`. It refuses a company that has rows in either database, because changing the tier moves no data.
- **No row means the shared tier**, because new companies are created at sign-up, in D1. So an enterprise company's row must exist before its data is loaded: run `tenant:set-tier` first, then `db:seed`. The same goes for its settings: the script also refuses a company that has saved any.
- **When in doubt, refuse.** If the lookup fails, or the tier or binding name is unknown, the call is refused with a 503. It never falls back to the shared database. The log says `tier_lookup_failed` or `unknown_route`.

**Why not D1?** The role is already read from D1 on every request, so the tier there would save a query. The bootcamp keeps D1 for sign-in data only, so we follow that. **The cost of this choice:** every request opens the shared database once for the lookup, even `who_am_i`. If that database is down, every company is refused, the enterprise one included.

**Moving a company to the enterprise tier** is an operator job: stop its writes, copy its rows, compare the counts, change its tier, then delete the old rows. Step 07 doesn't build this. Its enterprise company starts on the enterprise tier.

## 4. Every place that touches company data

### The tenant context

`resolveTenant()` in `src/tenant/context.ts` builds one `TenantContext` per request, after the token is verified: `{ orgId, userId, role, tier, binding }`, plus the app's client ID and a request ID for the logs. It can't be changed afterwards.

- **Company and user** come only from the verified token. A token speaks for one company for its whole life.
- **Role** is read from D1's membership table on every request. No membership, or an unknown role, is refused with a 403.
- **Tier and binding** are read from the `tenants` table on every request, after the membership check. So a removed person's call never reaches Neon.

**Tools never see the tier.** They get a smaller `ToolContext` (`src/tools/context.ts`) without the tier or binding, and with a `forTenant()` already tied to the caller.

The request ID is made by the server. It isn't `create_order`'s `requestId`, which comes from the AI app and stops duplicate orders.

Names are built in `src/tenant/names.ts`: `tenantKey(ctx, ...parts)`, `tenantObjectName(ctx)` and the `TenantEnvelope` type.

### Tools

None takes a company or user ID as input, and `test/data-matrix.test.ts` fails if one ever does. The one exception to its list of banned names is `role` in `invite_member`, which is the invited person's role, not the caller's.

| Tool | Company data it touches | How it gets the company | What changed |
| --- | --- | --- | --- |
| `describe_schema` | Neon: row counts, plus table definitions with no company data | `ctx.forTenant()` | Uses the context, and the router picks the database (3, 4) |
| `list_orders` | Neon: orders, customers | `ctx.forTenant()` | The same (3, 4), and its cursor records the company and user (3) |
| `get_sales_summary` | Neon: sales totals | `ctx.forTenant()` | The same (3, 4) |
| `answer_business_question` | Neon: sales, customers, products | `ctx.forTenant()` | The same (3, 4) |
| `compare_designs` | Neon: the old sheet and the sales tables | `ctx.forTenant()` | The same (3, 4) |
| `create_order` | Neon: **writes** orders and lines, and stores the user's ID | `ctx.forTenant()`, `ctx.userId` | The same (3, 4) |
| `who_am_i` | D1: the user's email, the company's name | `ctx` | Uses the context (3) |
| `list_company_members` | D1: members' names and emails. Admins only | `ctx.orgId`, `ctx.role` | Uses the context (3) |
| `list_my_companies` | D1: the names of the user's own companies and their role in each. No company IDs | `ctx.userId`, `ctx.orgId` | New (5). It says to reconnect to work in another company. No tool changes a token's company |
| `get_company_settings` | KV's copy, or else Neon: `company_settings` | `tenantKey()`, `ctx.forTenant()` | New (5) |
| `update_company_settings` | Neon: **writes** `company_settings`, then deletes KV's copy. Admins only | The same, and `ctx.role` | New (5) |
| `invite_member` | D1: **writes** an invitation. Admins only | `ctx.orgId`, `ctx.userId`, `ctx.role` | New (5) |
| `remove_member` | D1: **deletes** a membership and that person's tokens and consent for this company, and cancels their invitations. Admins only | The same | New (5) |

Numbers in brackets are the README instruction that makes the change. The enterprise database being down fails only that company's calls. They don't fall back.

An admin tool answers anyone else with "Forbidden (403)". The role is read from D1 on that same call, so a demoted admin is refused on their next one.

### Resources, prompts and KV

| Place | Today | Plan |
| --- | --- | --- |
| Resources | None | Any added later get the context. Their addresses never name a company. `test/tenancy/` fails until it has attacks for them |
| Prompts | None | The same |
| Workers KV | A copy of each company's settings, under `org:<orgId>:settings`, deleted on every update | **Done (5).** See below |

### Company settings

A company can set its currency, the month its fiscal year starts and a monthly sales threshold. They are saved in `company_settings` (`0011`) in the company's own database, under the same policy as every other table. `src/settings.ts` is the only code that reads or writes them.

- **The copy in KV can be out of date.** Usually a change shows everywhere within about a minute. If a read and an update cross, or KV fails to delete the copy, the old values can last until the copy expires, after 5 minutes. That is fine for these settings. Roles and tiers are never cached.
- **The enterprise company's settings are copied into the shared KV namespace too**, under its own key. No sales data goes there. If its contract doesn't allow that, its settings must skip the cache.
- **If KV is down or holds something invalid,** the server reads Neon.
- **Nothing acts on the settings yet.** Changing the currency converts nothing. The threshold is for step 15.

### Database access

| Place | Today | Plan |
| --- | --- | --- |
| `forTenant()` in `src/db/client.ts` | The only place the Worker reaches a company's data. Sets the company for one transaction. Uses `HYPERDRIVE` for the shared tier and `HYPERDRIVE_ENTERPRISE` for the enterprise company. A missing or unknown tier throws | **Done (4).** The binding is chosen here, and nowhere else |
| `readRoute()` in the same file | Reads the caller's own `tenants` row from the shared database. It is the one thing the enterprise company reads there | **Done (4)** |
| `create_order`'s lock | The lock's name is built with the tenant helper | **Done (3)** |
| Hyperdrive | Query caching is off in both configs, because the cache can't see which company is set | **Done (4)** |

### Sign-in

| Place | Today | Plan |
| --- | --- | --- |
| Access token | Carries the company chosen when connecting (`org_id`) | No change. One token, one company |
| Membership and role | Read from D1 on every request, so a removed or demoted person is stopped on their next call | **Done (3)** |
| `/select-company` and `/consent` | List only the signed-in user's own companies | Consent now says that an admin's app can change settings and members (5) |
| `/invitations` | Shows a signed-in person the invitations to their own verified address, to accept or decline | **New (5)** |
| New and refreshed tokens | Refused for a company the person is no longer in | **Done (5)** |
| Better Auth's own organization routes under `/api/auth/` | All switched off, except choosing a company and accepting or declining an invitation, which our pages use | **Done (5).** A test fails if an upgrade adds a route that isn't on either list |
| Sign-in rate limits | Counted per IP address in D1 | No change |

### Members and invitations

**Inviting.** An admin invites an email address, and it can be accepted for 48 hours. Inviting the same address again renews it. The tool never says whether an address already has an account, unless that person is already in the company. Nothing in the reply lets someone else in: the admin only passes on the address of the `/invitations` page.

**Accepting** needs all of these, on our page and on Better Auth's own route:

1. a signed-in user whose **verified** email is the invited one;
2. an invitation that is still waiting and hasn't expired;
3. an inviter who is still an admin of that company.

**The limit: this server sends no email.** It can't send the invitation, and it can't check that an address belongs to the person who signed up with it. So nobody's email is verified until an operator does it by hand: `npm run user:verify-email -- --email <address> --remote`. Run it only after the person has confirmed, *from that mailbox*, that the account is theirs. This stands in for a real verification email, and a paying client would need one before inviting real people.

**Removing** someone deletes their membership first, so their next call gets a 403. Then it cancels invitations to them and deletes their refresh tokens, stored access tokens and consent for this company. Calling it again finishes a removal that stopped half-way. Their other companies aren't touched.

- **The tokens are deleted, not marked as revoked.** Better Auth takes a revoked token that is used again as stolen, and then cancels that person's connections to every company in that app.
- **An access token they already hold** stays valid until it expires, but every request checks the membership, so it opens nothing.
- **Admins can't remove themselves,** so a company keeps at least one. Two admins who remove each other at the same moment could still leave none, and an operator would have to fix that.
- **Removal doesn't ask first.** The tool's description tells the AI app to confirm with the user, which isn't a control. Step 16 adds a real confirmation.

### Logs

| Log line | What it holds |
| --- | --- |
| "Tool call" (`src/call-log.ts`) | One per call: company, user, app, request ID, tool, outcome, time taken, and a code when there is one. The outcome is `ok`, `refused` or `failed` |
| "Settings cache failed" (`src/settings.ts`) | Company, request ID and an error code |
| "Database connection dropped" and "Closing the database connection failed" (`src/db/client.ts`) | Company, request ID and an error code |

Calls refused before a tool runs are logged too: a removed member, a failed tier lookup, an unknown tool, or input the schema doesn't allow. A failed tier lookup also logs the database's error code as `cause`. Requests with no valid token aren't, because nobody is known yet.

No log line may ever hold a token, a tool's input or result, SQL, a row, or an email address.

### Operator scripts

These run on our own machine as the database owner, which **skips RLS**.

| Script | What it does |
| --- | --- |
| `db:migrate` | Migrates every tenant database in one run, the shared one first, and stops at the first failure. It can't migrate only one, so they can't drift apart (4) |
| `tenant:set-tier` | The only way to change a tier (4). Refuses an ID that no company in D1 has (8) |
| `user:verify-email` | Marks one person's email as verified in D1. It refuses if nobody has signed up with it (5) |
| `db:seed` | Reads the company's tier and loads into that company's own database (4). Refuses an ID that no company in D1 has (8) |
| `tenant:remove-unknown` | Removes data saved under an ID that no company has. It shows the rows first, and deletes only if the number is still the same. It refuses a real company (8) |
| `db:connector-password`, `hyperdrive:create` | Work for both databases (4) |
| `db:explore` | No change. It uses only the demo company and rolls everything back |

### Later steps

Durable Object names (step 11) come from `tenantObjectName(ctx)`. Queue messages, Workflow runs, tasks and events (steps 12 to 15) carry a `TenantEnvelope { orgId, userId, requestId }`, and the handler checks the user's membership and role again before acting.

## 5. Gaps found while reading the code

| # | Gap | Risk today | Fix |
| --- | --- | --- | --- |
| 1 | A `list_orders` cursor didn't record its company or user | There was no leak: the company always comes from the token | **Fixed (3).** It records both, and is refused for anyone else. It isn't signed, because editing it only moves you around your own list. It isn't encrypted either: anyone who sees one can read the company's and user's IDs in it. Those open nothing, but keep cursors out of public screenshots |
| 2 | Successful and refused calls weren't logged, and two error lines didn't name the company | We couldn't tell which company a problem affected | **Fixed (3).** One line per tool call |
| 3 | **Nobody could accept an invitation.** The server sends no email, so no address was ever verified, but only a verified email may accept | Checking an address by hand doesn't scale, and it depends on the operator doing it properly | **Closed for the bootcamp (5)** with `user:verify-email`. Real email is still missing |
| 4 | By default, Better Auth's own accept route doesn't ask for a verified email with our kind of invitation ID | None now. Before, someone could sign up with an address that isn't theirs and accept its invitation, if they had the invitation's ID | **Fixed (5)** with `requireEmailVerificationOnInvitation` |
| 5 | A removed member's refresh tokens and consent records stayed in D1 | None now. They were already refused on every call, because membership is checked each time | **Fixed (5).** Both are deleted on removal, and no new token is made for a company the person isn't in |
| 6 | No limits per company | One busy company could slow the shared tier | **Still open.** Add the limits beside the settings and enforce them in step 11. An admin must not be able to change them |
| 7 | No way to close a company | Nothing to close yet | Must cover Neon, KV and D1. Step 07 doesn't ask for it, so it stays open |
| 8 | `tenant:set-tier` and `db:seed` took any ID. On 27 December 2026 a placeholder was passed instead of a company's ID. It got the enterprise binding, which only one company can have, and 645 rows of sample data | None now. No real company's data was shown or changed | **Fixed (8).** Both look the company up in D1 before they open Neon, and stop if they can't |

## Test results

Run on 26 December 2026 with `npm test`. **Every attempt failed, in both directions, and no leak was found.** To run only this suite and print the counts below: `npx vitest run test/tenancy/ --reporter=verbose`.

`test/tenancy/cross-tenant.test.ts` has two companies, one on each tier. Each attacks the other, through the real server with real sign-ins.

**The attacks could have worked.** The two companies' data is in different databases, so most attacks would fail for that reason alone. So the suite also puts a copy of each company's rows in the other's database, as a bad migration might. Only the company filters and RLS then hide them.

### What was tried

460 attempts in each direction, 920 in all:

| Attempt | Each way | Result |
| --- | --- | --- |
| All 13 tools, used normally | 30 | Nothing of the other company's, and no row from the wrong database |
| The other company's IDs added to each tool's input | 130 (13 calls, 10 fields each) | Every call refused, naming every added field |
| The other company's names, order numbers, emails and IDs, in every text field | 154 | The same answer as for a made-up one, so it doesn't confirm that they exist |
| Its `list_orders` cursor, as it is or edited | 5 | Refused. One edited to look like our own shows only our own orders |
| The request ID and details of its orders in `create_order` | 2 | "No customer has the name" |
| The real IDs of its orders and customers, in SQL sent as the Worker's own role | 10 | Reads find nothing. Writes are refused by RLS, a foreign key or a missing permission |
| Every company filter removed from the tools' SQL | 30 | RLS alone gives exactly the normal replies |
| The settings cache | 20 | The tools use only our own key |
| Resources and prompts, by guessed address | 15 | The server has none |
| Switching to a company the user isn't in: in the picker, session, token, a refresh, a header, the URL or `_meta` | 15 | Refused or ignored |
| After removal: all 13 tools, the old refresh token, invitation, cursor and request ID | 49 | 403 on every call, and nothing else works |

- **No tool takes an order ID**, so the suite tries order numbers in the text fields and the real IDs in SQL. Every tool has its own list of fields to attack, and the typecheck fails if a new tool doesn't have one.
- **Nothing of the victim's changed.** Before and after the attempts that could write, the suite compares all of that company's rows in both databases, its members, invitations and connections, and its cached settings.
- **The filters were really gone.** With RLS switched off as well, the same queries do show the other company's rows.

### Would it notice a real leak?

Seven bugs were planted one at a time, in memory only. All seven were caught:

| Planted bug | What caught it |
| --- | --- |
| RLS switched off on the orders table | The order IDs in SQL, and the removed filters |
| The membership check skipped | The calls after removal |
| The settings key without the company | One company saw the other's sales threshold |
| Removal without its company filter | It removed the other company's admin |
| The cursor's owner check removed | The other company's cursor was accepted |
| The router always choosing the shared database | The enterprise company saw rows from the wrong database |
| One company filter missing in `compare_designs` | **Not this suite.** RLS hid it, and `test/query-check.test.ts` caught it |

### What this doesn't prove

- **The two Neon projects are really separate.** In the tests, both databases are on one test branch. The live test below used the real ones.
- **How KV behaves between locations.** The tests' KV has no delay. See "Company settings" for what the delay can do.
- **That every query has its company filter.** RLS hides a missing one from this suite, so `query-check` must keep passing too.

### Live test, 27 December 2026

On the deployed server, with two accounts in Claude and ChatGPT. Owner A's company is on the shared tier, and Owner B's is on the enterprise tier. Both started with the same 125 sample orders. [NOTES.md](NOTES.md) has the order details and the screenshots.

| What was tried | Result |
| --- | --- |
| Each owner lists orders and settings | A sees 126 orders, in PKR. B sees 127, in USD. Both have an order SO-2026-0126, for different customers |
| The same with the two apps swapped | Each app shows only the company of the person signed in |
| Each company's `list_orders` cursor used on the other's connection | Refused both ways: "That cursor was made for a different connection, so it can't be used here." |
| B is invited to A's company, has their email verified by hand, and accepts | B is an admin of their own company and a member of A's |
| B reconnects and picks each company in turn | Both work, and the picker doesn't loop |

**Which database each company reached,** from Hyperdrive's query counts:

| When | `learn-mcp-step-07` (shared) | `learn-mcp-step-07-enterprise` |
| --- | --- | --- |
| After only A had used the server | 240 | **0** |
| After B had used it too | 304 | **50** |

A's calls never reached the enterprise database, and B's did. The shared count rose too, because every company's tier is looked up there (section 3).

**This is a small test.** It covers the main paths with two people, not the 920 attempts above. Removing a member was tested only by the suite, not live.

## Sources

- Neon: [multitenancy](https://neon.com/docs/guides/multitenancy), [plans](https://neon.com/docs/introduction/plans), [API keys](https://neon.com/docs/manage/api-keys), [regions](https://neon.com/docs/introduction/regions), [history window](https://neon.com/docs/postgres/backup-restore/history-window), [instant restore](https://neon.com/docs/postgres/backup-restore/branch-restore), [databases](https://neon.com/docs/manage/databases)
- Cloudflare: [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/)
- Better Auth: [organization plugin](https://better-auth.com/docs/plugins/organization)
- The AI Agent Factory: [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/), [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/), [field guide F7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f7-the-multi-tenant-data-checklist), [field guide F9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/field-guide-securing-connectors/#f9-the-multi-tenant-sign-in-checklist)
