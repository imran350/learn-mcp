# Tenancy decision record

How Stockroom's sales server keeps its customer companies (tenants) apart, and why. Written on 25 December 2026, before any step 07 code, and updated as each instruction is built. Limits and prices were checked that day and can change.

**Status:** sections 1 to 3 are decided. Sections 4 and 5 are the plan for the step README's instructions 3 to 7. **Instructions 3 and 4 are built**, so every item marked (3) or (4) is done. Nothing is deployed yet, and no real company is on the enterprise tier yet.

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
- **No row means the shared tier**, because new companies are created at sign-up, in D1. So an enterprise company's row must exist before its data is loaded: run `tenant:set-tier` first, then `db:seed`.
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

None takes a company or user ID as input, and `test/data-matrix.test.ts` fails if one ever does.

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

Numbers in brackets are the README instruction that makes the change. The enterprise database being down fails only that company's calls. They don't fall back.

### Resources, prompts and KV

| Place | Today | Plan |
| --- | --- | --- |
| Resources | None | Any added later get the context. Their addresses never name a company |
| Prompts | None | The same |
| Workers KV | None | Company settings, under `tenantKey(ctx, "settings")`, cleared on update (5) |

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
| Membership and role | Read from D1 on every request, so a removed or demoted person is stopped on their next call | Moves into the tenant module, with tests (3) |
| `/select-company` and `/consent` | List only the signed-in user's own companies | No change |
| Better Auth's own organization routes under `/api/auth/` | Reachable by a signed-in browser, beside our tools | Must follow the same invitation rules as the tools (5) |
| Sign-in rate limits | Counted per IP address in D1 | No change |

### Logs

| Log line | What it holds |
| --- | --- |
| "Tool call" (`src/call-log.ts`) | One per call: company, user, app, request ID, tool, outcome, time taken, and a code when there is one. The outcome is `ok`, `refused` or `failed` |
| "Database connection dropped" and "Closing the database connection failed" (`src/db/client.ts`) | Company, request ID and an error code |

Calls refused before a tool runs are logged too: a removed member, a failed tier lookup, an unknown tool, or input the schema doesn't allow. A failed tier lookup also logs the database's error code as `cause`. Requests with no valid token aren't, because nobody is known yet.

No log line may ever hold a token, a tool's input or result, SQL, or a row.

### Operator scripts

These run on our own machine as the database owner, which **skips RLS**.

| Script | What it does |
| --- | --- |
| `db:migrate` | Migrates every tenant database in one run, the shared one first, and stops at the first failure. It can't migrate only one, so they can't drift apart (4) |
| `tenant:set-tier` | The only way to change a tier (4) |
| `db:seed` | Reads the company's tier and loads into that company's own database (4) |
| `db:connector-password`, `hyperdrive:create` | Work for both databases (4) |
| `db:explore` | No change. It uses only the demo company and rolls everything back |

### Later steps

Durable Object names (step 11) come from `tenantObjectName(ctx)`. Queue messages, Workflow runs, tasks and events (steps 12 to 15) carry a `TenantEnvelope { orgId, userId, requestId }`, and the handler checks the user's membership and role again before acting.

## 5. Gaps found while reading the code

| # | Gap | Risk today | Fix |
| --- | --- | --- | --- |
| 1 | A `list_orders` cursor didn't record its company or user | There was no leak: the company always comes from the token | **Fixed (3).** It records both, and is refused for anyone else. It isn't signed, because editing it only moves you around your own list |
| 2 | Successful and refused calls weren't logged, and two error lines didn't name the company | We couldn't tell which company a problem affected | **Fixed (3).** One line per tool call |
| 3 | **Nobody could accept an invitation.** The server sends no email, so no address is ever verified, but only a verified email may accept | Invitations aren't built yet | Decide at instruction 5 how a test user's email gets verified |
| 4 | By default, Better Auth's own accept route doesn't ask for a verified email with our kind of invitation ID | Someone could sign up with an address that isn't theirs and accept its invitation, if they had the invitation's ID | Turn on `requireEmailVerificationOnInvitation` (5) |
| 5 | A removed member's refresh tokens and consent records stay in D1 | They are still refused on every call, because membership is checked each time | Delete both on removal (5) |
| 6 | No limits per company | One busy company could slow the shared tier | Store the limits with the settings (5), enforce them in step 11 |
| 7 | No way to close a company | Nothing to close yet | Must cover Neon, KV and D1. Step 07 doesn't ask for it, so it stays open |

## Test results

Filled in at instruction 7, when `test/tenancy/` runs with one shared and one enterprise company.

## Sources

- Neon: [multitenancy](https://neon.com/docs/guides/multitenancy), [plans](https://neon.com/docs/introduction/plans), [API keys](https://neon.com/docs/manage/api-keys), [regions](https://neon.com/docs/introduction/regions), [history window](https://neon.com/docs/postgres/backup-restore/history-window), [instant restore](https://neon.com/docs/postgres/backup-restore/branch-restore), [databases](https://neon.com/docs/manage/databases)
- Cloudflare: [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/)
- Better Auth: [organization plugin](https://better-auth.com/docs/plugins/organization)
- The AI Agent Factory: [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/), [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/), [field guide F7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f7-the-multi-tenant-data-checklist), [field guide F9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/field-guide-securing-connectors/#f9-the-multi-tenant-sign-in-checklist)
