/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { type Migration, orderMigrations, runMigrations } from "../db/migrate.ts";
import { countRows, seedCompany } from "../db/seed.ts";
import { withDb } from "../src/db/client.ts";

// These run against this test run's own Neon branch (test/global-setup.ts),
// already migrated, so they exercise real Postgres, not a mock.

const SLOW = { timeout: 30_000 };

// The same SQL files the runner applies, bundled into the test.
const FILES = import.meta.glob<string>("../db/migrations/*.sql", { query: "?raw", import: "default", eager: true });
const MIGRATIONS: Migration[] = Object.entries(FILES).map(([path, sql]) => ({ name: path.split("/").at(-1) ?? path, sql }));

async function asOwner<T>(run: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
	client.on("error", (error) => console.error("Neon connection error", error.message));
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

describe("the Worker's database connection", () => {
	it("connects as the read-only stockroom_reader, scoped to the caller's company", SLOW, async () => {
		const seen = await withDb({ orgId: "org-a" }, async (db) => {
			const [row] = await db.query<{ who: string }>("SELECT current_user AS who", []);
			return { who: row?.who, orgId: db.orgId };
		});
		expect(seen).toEqual({ who: "stockroom_reader", orgId: "org-a" });
	});

	it("can read tables but not write or create them", SLOW, async () => {
		await withDb({ orgId: "org-a" }, async (db) => {
			const rows = await db.query("SELECT name FROM public.schema_migrations", []);
			expect(rows.length).toBeGreaterThan(0);
			await expect(db.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", ["x", "y"])).rejects.toThrow(
				/permission denied/,
			);
			await expect(db.query("CREATE TABLE public.sneaky (id int)", [])).rejects.toThrow(/permission denied/);
		});
	});
});

describe("the flat spreadsheet table (0002)", () => {
	it("holds the same 245 demo rows on every branch, readable by stockroom_reader", SLOW, async () => {
		const stats = await withDb({ orgId: "demo" }, async (db) => {
			const [row] = await db.query<{ total: string; multi: string; orgs: string }>(
				`SELECT count(*) AS total,
				        count(*) FILTER (WHERE product_name LIKE '%;%') AS multi,
				        count(DISTINCT org_id) AS orgs
				   FROM staging.flat_sales WHERE org_id = $1`,
				[db.orgId],
			);
			return row;
		});
		// count() comes back as text: Postgres bigint can be bigger than a JS number.
		expect(stats).toEqual({ total: "245", multi: "4", orgs: "1" });
	});

	it("contains the anomalies the normalization steps fix", SLOW, async () => {
		const conflicts = await withDb({ orgId: "demo" }, (db) =>
			db.query<{ name: string; values: string }>(
				`SELECT customer_name AS name, string_agg(DISTINCT customer_city, ' / ') AS values
				   FROM staging.flat_sales WHERE org_id = $1
				  GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1
				 UNION ALL
				 SELECT product_name, string_agg(DISTINCT product_category, ' / ')
				   FROM staging.flat_sales WHERE org_id = $1 AND product_name NOT LIKE '%;%'
				  GROUP BY product_name HAVING count(DISTINCT product_category) > 1`,
				[db.orgId],
			),
		);
		expect(conflicts).toEqual([
			{ name: "Al-Noor Traders", values: "Islamabad / Rawalpindi" },
			{ name: "Bubble Wrap Roll 50m", values: "Packaging / Packing" },
		]);
	});

	it("returns dates as the calendar day, not a shifted JS Date", SLOW, async () => {
		const [first] = await withDb({ orgId: "demo" }, (db) =>
			db.query<{ order_date: unknown }>("SELECT order_date FROM staging.flat_sales WHERE org_id = $1 AND row_no = 1", [db.orgId]),
		);
		expect(first?.order_date).toBe("2026-01-02");
	});

	it("can't be changed by stockroom_reader", SLOW, async () => {
		await withDb({ orgId: "demo" }, async (db) => {
			await expect(db.query("UPDATE staging.flat_sales SET customer_city = 'x' WHERE org_id = $1", [db.orgId])).rejects.toThrow(
				/permission denied/,
			);
			await expect(db.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [db.orgId])).rejects.toThrow(/permission denied/);
		});
	});
});

/** Runs as the owner in a transaction that is always rolled back, so tests never affect each other. */
function rolledBack<T>(run: (client: Client) => Promise<T>): Promise<T> {
	return asOwner(async (client) => {
		await client.query("BEGIN");
		try {
			return await run(client);
		} finally {
			await client.query("ROLLBACK");
		}
	});
}

describe("the normalized tables (0003 to 0005)", () => {
	it("keep every sale: 251 lines, 125 orders, the same revenue as the sheet", SLOW, async () => {
		const [totals] = await withDb({ orgId: "demo" }, (db) =>
			db.query(
				`SELECT count(*)::int AS lines, count(DISTINCT order_id)::int AS orders,
				        sum(quantity * unit_price) =
				          -- Summed from the raw text cells, without using 1NF.
				          (SELECT sum(q::numeric * u::numeric) FROM staging.flat_sales f,
				                  ROWS FROM (string_to_table(f.quantity, $2), string_to_table(f.unit_price, $2)) AS c (q, u)
				            WHERE f.org_id = $1) AS same_revenue
				   FROM public.order_items WHERE org_id = $1`,
				[db.orgId, "; "],
			),
		);
		expect(totals).toEqual({ lines: 251, orders: 125, same_revenue: true });
	});

	it("settle the two contradictions, and are readable by stockroom_reader", SLOW, async () => {
		await withDb({ orgId: "demo" }, async (db) => {
			expect(await db.query("SELECT city FROM public.customers WHERE org_id = $1 AND name = $2", [db.orgId, "Al-Noor Traders"])).toEqual([
				{ city: "Islamabad" },
			]);
			expect((await db.query("SELECT name FROM public.categories WHERE org_id = $1 ORDER BY name", [db.orgId])).map((r) => r.name)).toEqual([
				"Cleaning",
				"Office",
				"Packaging",
				"Storage",
			]);
			await expect(db.query("UPDATE public.customers SET city = $2 WHERE org_id = $1", [db.orgId, "x"])).rejects.toThrow(/permission denied/);
		});
	});

	it("keep the price paid when the catalog price changes", SLOW, async () => {
		await rolledBack(async (client) => {
			const revenue = "SELECT sum(quantity * unit_price) AS r FROM public.order_items WHERE org_id = $1";
			const before = (await client.query(revenue, ["demo"])).rows[0]?.r;
			await client.query("UPDATE public.products SET list_price = list_price * 2 WHERE org_id = $1", ["demo"]);
			expect((await client.query(revenue, ["demo"])).rows[0]?.r).toBe(before);
		});
	});

	// Each statement breaks one rule. org-b is another company with its own copy of the data.
	const ids = "(SELECT order_id FROM public.orders WHERE org_id = @ORG ORDER BY order_id LIMIT 1)";
	const product = "(SELECT product_id FROM public.products WHERE org_id = @ORG ORDER BY product_id LIMIT 1)";
	const customer = "(SELECT customer_id FROM public.customers WHERE org_id = @ORG ORDER BY customer_id LIMIT 1)";
	const of = (sql: string, org: string) => sql.replace("@ORG", `'${org}'`);
	it.each([
		["an order for another company's customer", /foreign key/, `INSERT INTO public.orders (org_id, customer_id, order_no, order_date) VALUES ('org-b', ${of(customer, "demo")}, 'X-1', '2026-01-01')`],
		["a line for another company's product", /foreign key/, `INSERT INTO public.order_items VALUES ('org-b', ${of(ids, "org-b")}, 99, ${of(product, "demo")}, 1, 1)`],
		["a line on another company's order", /foreign key/, `INSERT INTO public.order_items VALUES ('org-b', ${of(ids, "demo")}, 99, ${of(product, "org-b")}, 1, 1)`],
		["a quantity of zero", /check constraint/, "UPDATE public.order_items SET quantity = 0 WHERE org_id = 'demo'"],
		["a negative price", /check constraint/, "UPDATE public.products SET list_price = -1 WHERE org_id = 'demo'"],
		["a second customer with the same email", /unique constraint/, "INSERT INTO public.customers (org_id, name, email, city) SELECT org_id, 'Copy', email, city FROM public.customers WHERE org_id = 'demo'"],
		["a customer with no city", /not-null constraint/, "INSERT INTO public.customers (org_id, name, email) VALUES ('demo', 'A', 'a@b.example')"],
	])("refuse %s", SLOW, async (_what, message, sql) => {
		await rolledBack(async (client) => {
			await seedCompany(client, "org-b");
			await expect(client.query(sql)).rejects.toThrow(message);
		});
	});
});

describe("seeding a company", () => {
	it("copies all the demo data once, with links inside the new company", SLOW, async () => {
		await rolledBack(async (client) => {
			const demo = await countRows(client, "demo");
			expect(demo).toEqual({ "staging.flat_sales": 245, customers: 9, categories: 4, products: 11, orders: 125, order_items: 251 });
			expect(await seedCompany(client, "org-b")).toBe(true);
			expect(await countRows(client, "org-b")).toEqual(demo);
			// Running it again changes nothing, for either company.
			expect(await seedCompany(client, "org-b")).toBe(false);
			expect(await countRows(client, "org-b")).toEqual(demo);
			expect(await countRows(client, "demo")).toEqual(demo);

			// Same customer and product on every line, not just the same number of lines.
			const lines = `SELECT o.order_no, i.line_no, c.email, p.name, g.name AS category, i.quantity, i.unit_price
			                 FROM public.order_items i
			                 JOIN public.orders o USING (org_id, order_id)
			                 JOIN public.customers c USING (org_id, customer_id)
			                 JOIN public.products p USING (org_id, product_id)
			                 JOIN public.categories g USING (org_id, category_id)
			                WHERE i.org_id = $1 ORDER BY 1, 2`;
			expect((await client.query(lines, ["org-b"])).rows).toEqual((await client.query(lines, ["demo"])).rows);
		});
	});

	it("refuses the demo company and anything that isn't a company ID", SLOW, async () => {
		await rolledBack(async (client) => {
			await expect(seedCompany(client, "demo")).rejects.toThrow(/already has the sample data/);
			await expect(seedCompany(client, "org:b")).rejects.toThrow(/isn't a company ID/);
		});
	});
});

describe("the migration runner", () => {
	it("applied every file once, and a second run changes nothing", SLOW, async () => {
		const result = await asOwner((client) => runMigrations(client, MIGRATIONS));
		expect(result.applied).toEqual([]);
		expect(result.alreadyApplied).toEqual(orderMigrations(MIGRATIONS).map((m) => m.name));
	});

	it("refuses a migration that was edited after it ran", SLOW, async () => {
		const edited = MIGRATIONS.map((m, i) => (i === 0 ? { ...m, sql: `${m.sql}\n-- changed` } : m));
		await expect(asOwner((client) => runMigrations(client, edited))).rejects.toThrow(/was edited after it ran/);
	});

	it("refuses when an applied migration's file is gone", SLOW, async () => {
		await expect(asOwner((client) => runMigrations(client, []))).rejects.toThrow(/its file is gone/);
	});

	it("rolls back a failing migration completely", SLOW, async () => {
		const broken = [...MIGRATIONS, { name: "9999_broken.sql", sql: "CREATE TABLE public.half_done (id int); SELECT * FROM no_such_table;" }];
		await expect(asOwner((client) => runMigrations(client, broken))).rejects.toThrow(/9999_broken.sql" failed and was rolled back/);
		const leftovers = await asOwner(async (client) => {
			const tables = await client.query("SELECT to_regclass('public.half_done') AS t");
			const recorded = await client.query("SELECT 1 FROM public.schema_migrations WHERE name = '9999_broken.sql'");
			return { table: tables.rows[0]?.t, recorded: recorded.rows.length };
		});
		expect(leftovers).toEqual({ table: null, recorded: 0 });
	});

	it("rejects badly named or duplicate-numbered files before touching the database", () => {
		expect(() => orderMigrations([{ name: "create_customers.sql", sql: "" }])).toThrow(/must be named like/);
		expect(() =>
			orderMigrations([
				{ name: "0002_a.sql", sql: "" },
				{ name: "0002_b.sql", sql: "" },
			]),
		).toThrow(/share the number 0002/);
	});
});
