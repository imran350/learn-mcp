https://learn-mcp-step-08.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 12 · total 12
Defence video: https://www.youtube.com/watch?v=waFgFVpAxkY

# Step 08 notes: Semantic search with pgvector

## What I built and how to run it

The server can now search a company's sales policies and products by meaning. Three tools are new:

- **`search_sales_policy`** returns up to three of the company's own rules, each with its document and line. When no rule is close enough, it says that the policies don't cover the question.
- **`find_products`** finds products by what they are for, and also by a code or size such as `500mm`.
- **`add_policy_document`** adds a policy or replaces a whole one. Only an admin can use it.

Policies are split into one passage per rule. The passages and their embeddings (bge-m3 on Workers AI) are in the same Neon databases as the sales data, under the same forced row-level security.

Run it from this folder:

| Command | What it does |
| --- | --- |
| `npm install` | Installs the packages |
| `npm run dev` | Runs the server on this computer. It needs `.dev.vars` and `.env`, which aren't committed |
| `npm run typecheck` | Checks the types |
| `npm test` | Runs all 391 tests, in about 15 minutes. It needs `.env.neon`, because each run makes a temporary Neon branch and deletes it |
| `npm run eval:retrieval` | Asks the retrieval questions with the real model. It also needs `.env.embeddings` |
| `npm run embed` | Loads and embeds the policies in `policies/` and the product descriptions, for the companies you name |
| `npm run db:migrate -- --branch step-08` | Migrates both tenant databases |
| `npm run deploy` | Deploys the server |

To set up an enterprise company, the order matters: the owner signs up, then `tenant:set-tier`, then `db:seed`, then `embed`.

## Deploy

Deployed on 29 December 2026 as `learn-mcp-step-08`, version `5bece86b`.

- **Before the deploy:** all 391 tests passed, and migration 0013 was applied to both live Neon databases.
- **Secrets:** `BETTER_AUTH_SECRET` is the only one. The secrets file was deleted after the deploy.
- **Checks without signing in:** `/mcp` answers 401, and the metadata lists the scope `sales`.

## Retrieval results

Measured on 29 December 2026 with the real model, bge-m3. The questions are in `evals/`.

| What was measured | Result |
| --- | --- |
| The right rule was in the top three | 10 of 10 |
| Abstained when the policies don't cover the question | 2 of 2 |
| Found the product by its code or size | 3 of 3 |
| Policy threshold | 0.57 |

CI gets the same counts with the test embedder. That one only compares words, so it shows that the code still works, not how good the real search is.

## Cost per 1,000 passages

| | Amount | Price |
| --- | --- | --- |
| Storage in Neon | About 14 MB: 6 MB of rules and embeddings, 8 MB of index | About $0.005 a month on a paid plan |
| Embedding them once on Workers AI | 25 to 47 Neurons | About $0.0003 to $0.0005 |

A question costs about 0.02 Neurons. The free plans are enough for this step: 10,000 Neurons a day, and 1 GB in each Neon project, which is roughly 70,000 passages.

## Live test

Done on 29 December 2026 with two companies: A on the shared tier, B on the enterprise tier in its own Neon project.

| Question | Company A in Claude | Company B in ChatGPT |
| --- | --- | --- |
| What is the most a new customer can get off a first order? | Up to 15% (discounts, line 3) | Up to 10% (discounts, line 3) |
| Do we match a competitor's lower price? | Abstained: the policies don't cover this | Abstained: the policies don't cover this |
| Screenshot | `claude.png` | `chatgpt.png` |

- **The same question gave each company its own rule,** with the document and line it came from.
- **Tenant isolation on the live databases.** Each company's rows are only in its own database. The one exception is B's routing row in the shared `tenants` table, which tells the server where B's data is. Row-level security is forced on all 14 tables that hold company data.

## My decisions

- Step 08's Neon branches start from the empty production branch, not from step-07.
- compatibilityDate stays at 2026-12-22.
- The model's name is saved on every embedded row, and a mismatch is an error, never "not covered".
- The Worker can delete a policy document, but it can never edit a passage.
- tenant:set-tier refuses a company that already has policies.
- Threshold 0.57: in the 12-question set the weakest correct rule scored 0.599 and the highest uncovered question (matching a competitor's lower price) scored 0.551, so 0.57 keeps every right answer and abstains on that one; the gap is only 0.048, so I re-measure when the policies change.
- Hybrid search is only for product codes. Policies are searched by meaning alone.
- The policy passages have an HNSW index with ef_search 200. At 12 rules, Postgres still scans every rule.
- CI uses the test embedder, has no secrets and runs only when step-08 files change.
- A test guard clears what an earlier test left behind, for example after a dropped connection.

## Known gaps

- A mistyped document ID in `add_policy_document` makes a second document instead of replacing the first.
- "500 mm" with a space isn't matched as a size. "500mm" is.
- "Coffee for the office" finds ballpoint pens.
- In Claude, Company A's rule that two discounts are never added together (discounts, line 5) wasn't in the top three. So the answer said that the rules it found don't say whether discounts can be combined.

## Practice

## Reflection

- What I learned: Semantic search must know when to stay silent. Below the threshold, the honest answer is "not in the policies", not the closest guess.
- What was hard, and how I got past it: Setting the threshold and proving each company gets only its own policy. At 0.55 the competitor price-match question slipped through at 0.551, so I measured the 12-question set with the real model and raised the threshold to 0.57; then I tested live in Claude and ChatGPT: 15% for Company A, 10% for Company B, and both abstained on the competitor question.
- What I will learn next on my own: MCP Apps widgets, showing tool results as a proper interface inside Claude and ChatGPT.
