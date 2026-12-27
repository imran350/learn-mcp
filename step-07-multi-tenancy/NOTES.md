https://learn-mcp-step-07.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2 · at home 11 · total 13

# Step 07 notes: Multi-tenant MCP servers and databases

## What I built and how to run it

One server now works for many companies (tenants) and keeps each one's data apart.

- **Two tiers.** Most companies share one Neon database, where row-level security hides every other company's rows. An enterprise company gets its own database, in its own Neon project. The tools don't know which tier a company is on.
- **One tenant context per request.** The company and user come only from the verified token. The role and tier are read from the databases on every call, so a removed or demoted person is stopped on their next one.
- **Company settings.** Currency, first month of the fiscal year and a monthly sales threshold. Only an admin can change them.
- **Members.** Admins can invite and remove people. An invited person accepts on the `/invitations` page, and someone in two companies chooses one when they connect.
- **Cross-tenant tests.** `test/tenancy/` has two companies attack each other: 460 attempts in each direction, and none worked.

Single sign-on (instruction 6) is optional, and I didn't build it. [TENANCY.md](TENANCY.md) has the comparison of isolation models, the decision, every place that touches company data, and the test results.

Run it from this folder:

| Command | What it does |
| --- | --- |
| `npm install` | Installs the packages |
| `npm run dev` | Runs the server on this computer. It needs `.dev.vars` and `.env`, which aren't committed |
| `npm run typecheck` | Checks the types |
| `npm test` | Runs all 262 tests, in about 10 minutes. It needs `.env.neon`, because each run makes a temporary Neon branch and deletes it |
| `npm run db:migrate -- --branch step-07` | Migrates both tenant databases |
| `npm run deploy` | Deploys the server |

To set up an enterprise company, the order matters: the owner signs up, then `tenant:set-tier`, and only then `db:seed` or any settings.

## Deploy

Deployed on 27 December 2026 as `learn-mcp-step-07`, version `6e6aac39`.

- **Databases:** the sign-in database (D1) had no migrations waiting, and both Neon databases answered "Nothing to apply".
- **Secrets:** `BETTER_AUTH_SECRET` is the only one. The server reaches both databases through Hyperdrive and holds no connection string. The secrets file was deleted after the deploy.
- **Checks without signing in:** `/mcp` answers 401, and the metadata lists the scope `sales`.

## Live test

Done on 27 December 2026 with two accounts of my own, each the owner of its own company.

| | Owner A's company | Owner B's company |
| --- | --- | --- |
| Tier | Shared | Enterprise, in its own Neon project |
| Sample data | 125 orders | 125 orders |
| Orders created | SO-2026-0126 for Al-Noor Traders (39,800) | SO-2026-0126 (19,900) and SO-2026-0127 (59,700) for Clifton Corner Store |
| Settings | PKR, fiscal year from July | USD, fiscal year from January |
| Total afterwards | 126 orders, 2,942,150 | 127 orders, 2,981,950 |

- **Each company saw only its own data.** SO-2026-0126 exists in both companies, as a different order for a different customer.
- **The same with the apps swapped.** First A used Claude and B used ChatGPT, then the other way round. Each app showed only the company of the person signed in.
- **A cross-company request was refused, both ways.** I gave each company's connection the page cursor from the other's `list_orders`. The server answered: "That cursor was made for a different connection, so it can't be used here."
- **One person in two companies.** A invited B, I verified B's email with `user:verify-email`, and B accepted. B was then an admin of their own company and a member of A's. The company picker in ChatGPT worked for both, with no loop.

**Which database each company reached.** Hyperdrive counts the queries sent to each database:

| When | Shared | Enterprise |
| --- | --- | --- |
| After only A had used the server | 240 | **0** |
| After B had used it too | 304 | **50** |

The enterprise database had no queries until B used the server. The shared count rose as well, because the server looks up every company's tier there.

## A mistake during the test, and its fix

I ran `tenant:set-tier` and `db:seed` with the placeholder text still in place of company B's ID. Both accepted it. The made-up company took the enterprise database's binding, which only one company can have, and 645 rows of sample data were copied in under its name. No real company's data was shown or changed.

- **Cleanup:** the new `tenant:remove-unknown` script first shows what it would delete. It then deleted exactly those 646 rows: the 645, and the company's row in the `tenants` table. It refuses a real company.
- **Fix:** `tenant:set-tier` and `db:seed` now look the ID up in the sign-in database, and refuse one that no company has. Six new tests cover this, including a replay of the mistake.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | Claude as Owner A: only company A's orders and settings |
| `claude-2.png` | Claude as Owner B, after the swap: only company B's |
| `claude-3.png` | Claude: company B's cursor refused on company A's connection |
| `chatgpt.png` | ChatGPT as Owner B: only company B's orders and settings |
| `chatgpt-2.png` | ChatGPT as Owner A, after the swap: only company A's |
| `chatgpt-3.png` | ChatGPT: company A's cursor refused on company B's connection |
| `hyperdrive-before.png` | Query counts when only A had used the server: 240 and 0 |
| `hyperdrive.png` | Query counts after B had used it too: 304 and 50 |

## My decisions

- The enterprise company gets its own Neon project, not a branch of learn-mcp: it has its own compute and restore, and learn-mcp stays under the Free plan's 10-branch limit. It runs the same migrations and RLS, so a wrong route would still show no other company's rows.
- Each company's tier lives in a tenants table in the shared database, read on every request and never cached. A failed lookup refuses the call instead of falling back to the shared database.
- The server sends no email, so an invitation can only be accepted by a verified email. Verification is a manual operator script, run only after the person confirms the mailbox is theirs.
- A removed member's tokens are deleted, not marked revoked, so their access to their other companies keeps working.
- After I seeded a placeholder company ID by mistake, I cleaned it up and made tenant:set-tier and db:seed refuse any ID that isn't a real company in the sign-in database.
- I replaced my personal Neon API keys with project-scoped keys, one per project, after finding that each key could open both projects.
- I skipped the optional per-company SSO (instruction 6) to finish the step on time.
- compatibilityDate stays at 2026-12-22, because the pinned runtime doesn't accept a newer date.

## Practice

## Reflection

- What I learned: Multi-tenancy is not one check. Tenant context must travel with every call, and a refusal must reveal nothing about the other company.
- What was hard, and how I got past it: Proving isolation honestly — cleaning eight screenshots of emails and IDs, and not claiming checks I did not actually run.
- What I will learn next on my own: Semantic search with pgvector, keeping tenant isolation inside the search itself.
