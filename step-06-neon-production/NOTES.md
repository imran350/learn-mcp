https://learn-mcp-step-06.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 3.5 · at home 0 · total 3.5
# Step 06 notes

## Deploy

- **Database:** migrations 0007 to 0009 were applied to the Neon branch `step-06`, which the live server uses, on 24 December 2026. Local development uses `step-06-dev`.
- **Secrets:** this was the Worker's first deploy, with `BETTER_AUTH_SECRET` as its only secret. It reaches the database only through the Hyperdrive binding, so it holds no connection string. I deleted the secrets file after the deploy.
- **Live checks:** `/mcp` answers 401 without a token, and the protected-resource metadata lists the scope `sales`.

## Client checks

- **Claude:** paged through the 125 orders, 20 at a time, and summarized the sales. It then created SO-2026-0126 for Al-Noor Traders, worth 45,050. Repeating the call with the same `requestId` returned the same order, and the count stayed at 126.
- **ChatGPT:** listed the 126 orders by page (page 1 of 7) and created SO-2026-0127 for Clifton Corner Store, worth 4,950. Its table shortened the order numbers and some customer names. That is only its display, not our data.
- **Not tested live:** a second company. Isolation between companies is shown by the data matrix and the query check below.

| Screenshot | Shows |
| --- | --- |
| `claude.png` | Paging through orders in Claude |
| `claude-2.png` | Creating an order in Claude |
| `claude-3.png` | Repeating the request in Claude: the same order, no duplicate |
| `chatgpt.png` | Paging through orders in ChatGPT |
| `chatgpt-2.png` | Creating an order in ChatGPT |
| `hyperdrive.png` | 56 queries through Hyperdrive on 24 December 2026 |

## Decisions

1. **Members and admins may both create orders.** Recording an order is everyday sales work, so it shouldn't need the admin role. In exchange, every order stores the ID of the user who made it, and the role is read again from the database on every call, so someone removed from the company is refused on their next call.
2. **The Worker's database role may add orders and order lines, and nothing else.** `stockroom_connector` can read the sales tables, but can't update or delete any row, or add a customer or product. The README allows "read and write the business tables", but `create_order` only ever inserts. A bug in a tool therefore can't change or erase what is already there. A later step that needs more must grant it in a migration.
3. **The owner role is kept out of the Worker, not limited by `FORCE`.** `neondb_owner` has `BYPASSRLS`, so `FORCE` doesn't limit it. The Worker never connects as the owner, and the query check uses that bypass on purpose.

## Row-level security

Migration 0009 puts the same policy on all ten tables that have an `org_id`: five in `public`, five in `staging`. It is enabled and forced, applies to every role, and compares `org_id` with `app.tenant_id` for both reading (`USING`) and writing (`WITH CHECK`). `forTenant()` sets that value for one transaction, from the verified token. With no company set, a query sees nothing and can write nothing.

**Scripts.** The owner skips the policies (decision 3), but the seed and migration scripts set the company anyway, so they also work for an owner without `BYPASSRLS`. A test runs the seed as a role that must obey the policies.

## Planted bugs

Each bug was planted alone on 24 December 2026, tested on its own temporary Neon branch, and removed. The two checks are:

- **Data matrix** (`test/data-matrix.test.ts`): every table and every tool, as each company and as none, using roles that obey the policies.
- **Query check** (`test/query-check.test.ts`): the same tool calls, run as the owner, which skips the policies. Every reply must equal the one the Worker's own role gets.

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| 1. The policy on `public.orders` with `WITH CHECK (true)` | **Caught** (3 tests failed) | Passed |
| 2. The order-date query in `answerQuestion()` on its own connection, outside `forTenant` | **Caught** (1 test failed) | **Caught** (1 test failed) |
| 3. `slow_products` without `WHERE p.org_id = $1` | Passed: it can't see this one | **Caught** (1 test failed) |

**Bug 1.** All four attempts to put another company's row in `orders` got past the policy. They stopped only at a foreign key, a different rule that happened to be in the way. A check of the policy's own text failed too. The query check passed because no tool asks for another company's `org_id`, so no reply changed.

**Bug 2.** With no company set, the policy hid everything. Every company was told it had no first or last order date, which gave 56 wrong values in the matrix. This bug hides a company's own data instead of leaking someone else's: it fails closed. The matrix sees it only because it also checks that each company gets everything of its *own*. The query check noticed as well, because the owner still got the dates.

**Bug 3.** Every reply was still correct, because the policy removed the other companies' products. That is why the matrix can't catch it. As the owner, `slow_products` listed every company's products, and the replies for all three companies differed. `companyQuery()` didn't stop it either: it only looks for `org_id = $1` somewhere in the SQL, and another part of the same query still had it.

**What this shows.** The filter in the SQL is the first guard and the policy is the second. The matrix proves the two together don't leak. Only the query check tests the first one by itself.

**Its limit.** The query check only catches a missing filter that changes a reply in the test data.

## Other gaps (book lesson 19.10)

- **"Not found" replies:** asking for another company's customer or product gives, word for word, the same reply as asking for a name that doesn't exist.
- **Ways around the policies:** a test fails if the Worker's role can reach a `SECURITY DEFINER` function, a view that isn't `security_invoker`, or a materialized view. There are none today.
- **`TRUNCATE`:** it ignores policies, so 0009 takes it from both roles, for today's tables and later ones. The owner had it on all 11 tables. It could grant it back to itself, so this prevents an accident, not a stolen owner password.
- **Logs and errors:** the Worker logs only the company, the tool and an error code. The migration and seed scripts no longer print an error that could contain a row's value.

## What the checks don't cover

- Response times aren't compared, so a tiny difference in speed could in theory hint that something exists.
- Local runs and tests don't use Hyperdrive. `hyperdrive.png` shows that the live server does, and its config has query caching off, but no test checks its pooling with two companies at once.

## Reflection

- What I learned: Production data tools need more than queries — pagination, transactions and repeat-request protection. A repeated create must not make a duplicate order.
- What was hard: The order counts 125, 126 and 127 confused me. Checking Neon directly showed each new order exists once, so the repeat made no duplicate; the count changed because paging happened before creation.
- What I will learn next: Multi-tenancy properly — isolation models, tenant context in every call, and cross-tenant tests.