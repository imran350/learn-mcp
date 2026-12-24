import type { TenantDb } from "./client.ts";

/**
 * Reads the design of the five business tables from Postgres itself, so the
 * answer can't drift from the migrations. It uses pg_catalog because
 * information_schema hides constraints from a role that can only read.
 */

/** The tables we describe, in reading order, and what one row of each means. */
export const TABLES = {
	customers: "One row per customer of the company, with their email and city.",
	categories: "One row per product category.",
	products: "One row per product, with today's catalog price (list_price).",
	orders: "One row per order: who placed it and when.",
	order_items:
		"One row per product on an order. unit_price is the price that order paid, copied on purpose so a later catalog price change never rewrites past sales.",
} as const;

export type TableName = keyof typeof TABLES;
const TABLE_NAMES = Object.keys(TABLES) as TableName[];

export interface TableDescription {
	name: TableName;
	purpose: string;
	/** This company's rows, not everyone's. */
	rowCount: number;
	columns: { name: string; type: string; nullable: boolean }[];
	/** As Postgres writes them, such as "PRIMARY KEY (org_id, order_id)". */
	primaryKey: string;
	foreignKeys: string[];
	uniqueKeys: string[];
	checks: string[];
}

const COLUMNS_SQL = `
	SELECT c.relname AS table_name, a.attname AS name,
	       format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable
	  FROM pg_catalog.pg_attribute a
	  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
	 WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1)
	   AND a.attnum > 0 AND NOT a.attisdropped
	 ORDER BY c.relname, a.attnum`;

const CONSTRAINTS_SQL = `
	SELECT c.relname AS table_name, k.contype::text AS kind, pg_get_constraintdef(k.oid) AS definition
	  FROM pg_catalog.pg_constraint k
	  JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
	 WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1)
	 ORDER BY c.relname, k.conname`;

const ROW_COUNTS_SQL = `
	SELECT 'customers' AS table_name, count(*)::int AS n FROM public.customers WHERE org_id = $1
	UNION ALL SELECT 'categories', count(*)::int FROM public.categories WHERE org_id = $1
	UNION ALL SELECT 'products', count(*)::int FROM public.products WHERE org_id = $1
	UNION ALL SELECT 'orders', count(*)::int FROM public.orders WHERE org_id = $1
	UNION ALL SELECT 'order_items', count(*)::int FROM public.order_items WHERE org_id = $1`;

export async function describeTables(db: TenantDb): Promise<TableDescription[]> {
	const columns = await db.catalogQuery<{ table_name: string; name: string; type: string; nullable: boolean }>(COLUMNS_SQL, [TABLE_NAMES]);
	const constraints = await db.catalogQuery<{ table_name: string; kind: string; definition: string }>(CONSTRAINTS_SQL, [TABLE_NAMES]);
	const counts = await db.companyQuery<{ table_name: string; n: number }>(ROW_COUNTS_SQL);

	return TABLE_NAMES.map((name) => {
		// Postgres's one-letter kinds: p primary, f foreign, u unique, c check.
		const definitions = (kind: string) =>
			constraints.filter((k) => k.table_name === name && k.kind === kind).map((k) => k.definition);
		return {
			name,
			purpose: TABLES[name],
			rowCount: counts.find((r) => r.table_name === name)?.n ?? 0,
			columns: columns.filter((c) => c.table_name === name).map(({ name, type, nullable }) => ({ name, type, nullable })),
			primaryKey: definitions("p")[0] ?? "none",
			foreignKeys: definitions("f"),
			uniqueKeys: definitions("u"),
			checks: definitions("c"),
		};
	});
}
