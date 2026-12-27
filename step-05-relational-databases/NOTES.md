https://learn-mcp-step-05.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 5 · at home 2 · total 7

# Step 05 notes

## Deploy

- **Database:** migrations 0001 to 0005 are applied to the Neon branch `step-05`, which the live server uses. Local development uses `step-05-dev`.
- **Secrets:** `npm run deploy:secrets` wrote `BETTER_AUTH_SECRET` and `DATABASE_URL` to a file in my temp folder, outside the repo, without printing them. I passed it to `npx cf deploy` with `--secrets-file`, then deleted it.
- **Live checks:** `/mcp` answers 401 without a token, and the protected-resource metadata is published with the scope `sales`.

## Client checks

- **Claude (claude.ai):** all five prompts ran through the Stockroom step 05 tools. The totals matched: 125 orders, 2,902,350 in revenue, and Al-Noor Traders on 24 Islamabad rows and 6 Rawalpindi rows. `claude.png` shows the schema explained through `describe_schema`, `claude-2.png` shows the best customers for November 2026 (Al-Noor Traders first with 107,360), and `claude-cities.png` shows the two-cities comparison.
- **ChatGPT:** I ran the schema prompt, the best-customers prompt and the two-cities prompt with @Stockroom step 05, shown in `chatgpt.png`, `chatgpt-2.png` and `chatgpt-cities.png`. The figures were the same as in Claude. The two-cities answer also drew small example tables (customer ID 101, orders SO-001 to SO-004). Those are illustrations, not our data.
- **My company's data:** I seeded my company with `npm run db:seed`, using the `companyId` from `who_am_i`'s structured result.
- **Not tested live:** a second company. Isolation between companies is shown by the leak tests in `test/sales-tools.test.ts`.

The sample data is generated, and includes orders dated up to 25 December 2026.

## From one flat table to 3NF

The sheet, `staging.flat_sales` (0002), has 245 rows, one per order line, with the customer and product details repeated on each. I corrected 0002 before its first commit, because a category conflict it describes was missing from the data, and reset `step-05-dev` to apply the corrected file. Each normal form is one migration. The 1NF and 2NF tables stay in `staging` so every stage can be queried; the final tables are in `public`.

In every table the company, `org_id`, is part of the key. It is left out of the rules below to keep them readable.

### 1NF: one value per cell (0003)

**Rule.** Every cell holds one value, and there are no repeating groups.

**What breaks it.** `product_name`, `product_category`, `quantity` and `unit_price`. Four rows hold lists in them:

| order_no | product_name | quantity | unit_price |
| --- | --- | --- | --- |
| SO-2026-0121 | Packing Tape (6-pack); Bubble Wrap Roll 50m | 4; 2 | 950.00; 2400.00 |

**The fix.** `staging.sales_1nf` has one row per product on an order. Those 4 rows become 10, so 245 rows become 251. `quantity` and `unit_price` are now real numbers, so they can be summed and checked.

**Still wrong.** The customer and product details are still repeated on every row.

### 2NF: depend on the whole key (0004)

**Rule.** 1NF, and every non-key column depends on the whole key, not just part of it.

**What breaks it.** A line is identified by (`order_no`, `product_name`), but:

- `order_date`, `customer_name`, `customer_email` and `customer_city` depend on `order_no` alone.
- `product_category` depends on `product_name` alone.

`quantity` and `unit_price` need both, so they stay on the line.

**The fix.** `staging.orders_2nf`, `staging.products_2nf` and `staging.order_items_2nf`.

**A decision.** A product now has one row, so it can have only one category. Bubble wrap was split almost evenly between "Packaging" and "Packing", so counting couldn't settle it. The migration says outright that "Packing" is a misspelling.

**Still wrong.** Al-Noor Traders' city is stored once per order: 12 orders say Islamabad and 3 say Rawalpindi.

### 3NF: depend on nothing but the key (0005)

**Rule.** 2NF, and no non-key column depends on another non-key column.

**What breaks it.** In `staging.orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, which isn't the key. They are facts about the customer, not the order.

**The fix.** `customers` holds each customer once, and `orders` points at it. Al-Noor Traders has one row and one city, Islamabad (Rawalpindi was an old branch address).

**Categories are a design choice, not a 3NF repair.** A product's category depends only on the product, so `products_2nf` was already fine. With a `categories` table, a product must point at a category that exists, so "Packing" can't come back as a typo.

**Nothing was lost.** 0005 compares its lines and revenue with 1NF and rolls back if they differ. Lines, orders and revenue are the same at every stage.

### The copy kept on purpose: `order_items.unit_price`

`unit_price` looks like a repeat of `products.list_price`, but they are two different facts: what this order paid, and what the product costs today. The steel shelf sold for 18,500 until June and 19,900 from July. If lines read the price from `products`, the July rise would have rewritten January's sales.

The sheet had no catalog price, so `list_price` starts as the price of each product's latest sale.

## The final design

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--o{ order_items : contains
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : groups

    customers {
        text org_id PK, UK
        bigint customer_id PK
        text name
        text email UK
        text city
    }
    categories {
        text org_id PK, UK
        bigint category_id PK
        text name UK
    }
    products {
        text org_id PK, FK, UK
        bigint product_id PK
        bigint category_id FK
        text name UK
        numeric list_price "today's price"
    }
    orders {
        text org_id PK, FK, UK
        bigint order_id PK
        bigint customer_id FK
        text order_no UK
        date order_date
    }
    order_items {
        text org_id PK, FK, UK
        bigint order_id PK, FK, UK
        integer line_no PK
        bigint product_id FK, UK
        integer quantity
        numeric unit_price "price paid, a copy on purpose"
    }
```

**The company is in every key.** `orders` has the primary key (`org_id`, `order_id`) and the foreign key (`org_id`, `customer_id`). One `org_id` column serves both, so an order can only point at a customer of its own company. Postgres refuses anything else, whatever the code does. This stops wrong links, not wrong reads: those are covered under the tools below.

**Other rules the database enforces**

- `NOT NULL` on every column.
- `CHECK`: quantity above 0, prices not negative, names not blank, `org_id` shaped like a real company ID.
- `UNIQUE` within a company: customer email, category name, product name, order number, and a product once per order.

To see the anomalies, and then see them gone, run these. Both roll back every change:

```bash
npm run db:explore -- --branch step-05-dev --file db/queries/flat-sales-anomalies.sql
npm run db:explore -- --branch step-05-dev --file db/queries/normalized-no-anomalies.sql
```

## The three sales tools

All three only read, and always answer for the company in the caller's token.

| Tool | Input | What it answers |
| --- | --- | --- |
| `describe_schema` | none | The five tables with their columns, keys and rules, read live from Postgres, and my company's row counts |
| `answer_business_question` | one of ten names, optional `from`, `to` and `limit` | Real sales figures |
| `compare_designs` | one of five names | Where the old sheet and the new tables disagree, and the anomalies behind it |

**The ten questions:** `monthly_revenue`, `top_products`, `slow_products`, `best_customers`, `quiet_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `largest_orders`, `price_changes`.

**No SQL from the model.** A question name picks a query written in `src/db/`. Dates and the limit are checked by the schema, then passed as parameters. Any other field is refused.

**How a company stays separate.** Tools use `companyQuery()` in `src/db/client.ts`, which always passes the token's company as `$1` and refuses SQL that doesn't contain `org_id = $1`. That catches a forgotten filter, not a badly written one, so the leak tests sign in as three companies and check every question for each. They fail when the filter is broken on purpose. Row-level security, in step 6, will make Postgres enforce it too.

**Limits.** The data records no currency, so the tools don't name one. In the sheet's totals, `compare_designs` leaves out rows whose cells hold several numbers, and says how many.

## My decisions

- My database design decisions are marked "A decision" (2NF) and "Categories are a design choice" (3NF) in the walkthrough above, and the tools connect with the read-only stockroom_reader role, never the owner.

## Reflection

- What I learned: A relational schema in Neon, read through tools, lets the model answer sales questions from real rows instead of guessing. describe_schema shows the model the tables first.
- What was hard: Verifying the answers. I matched Claude and ChatGPT figures against the database — 125 orders, revenue 2,902,350, November ranking — and learned ChatGPT's small example tables were illustrations, not our data.
- What I will learn next: Production data tools on Neon — Hyperdrive, transactions, and row-level security so the database itself enforces company isolation. 
