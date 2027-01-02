import { type DatabaseBinding, DEDICATED_BINDINGS, SHARED_BINDING } from "../src/tenant/route.ts";
import { DEMO_ORG, setCompany } from "./company.ts";
import type { SqlClient } from "./migrate.ts";
import type { FindCompany } from "./real-company.ts";
import type { InDatabase } from "./tenant-route.ts";

/**
 * Removes what was saved in Neon under an ID that no company has, such as a
 * mistyped one. It can't remove a real company's data: it refuses any ID that
 * the sign-in database knows, and the demo company, which every seed copies.
 */

/**
 * Every table with an org_id. A table comes before the ones it points to, or its
 * foreign keys would stop the delete. test/tenant-routing.test.ts fails when a
 * migration adds a table that isn't here.
 */
export const COMPANY_TABLES = [
	// Deleting a document takes its passages along, so they come first, to be counted.
	"public.policy_passages",
	"public.policy_documents",
	"public.order_items",
	"public.orders",
	"public.products",
	"public.categories",
	"public.customers",
	"public.company_settings",
	"public.company_playbook",
	"staging.order_items_2nf",
	"staging.orders_2nf",
	"staging.products_2nf",
	"staging.sales_1nf",
	"staging.flat_sales",
	"public.tenants",
] as const;

/** The shared database last: its tenants row says where the rest is, so a run that stops half-way can be repeated. */
const DATABASES: readonly DatabaseBinding[] = [...DEDICATED_BINDINGS, SHARED_BINDING];

export interface Leftover {
	binding: DatabaseBinding;
	table: (typeof COMPANY_TABLES)[number];
	rows: number;
}

async function count(client: SqlClient, sql: string, orgId: string): Promise<number> {
	return Number((await client.query(sql, [orgId])).rows[0]?.n);
}

/** What the ID has, in every tenant database. Changes nothing. */
export async function findLeftovers(inDatabase: InDatabase, find: FindCompany, orgId: string): Promise<Leftover[]> {
	if (orgId === DEMO_ORG) throw new Error("The demo company is the sample data that every seed copies, so it can't be removed.");
	const company = await find(orgId);
	if (company) throw new Error(`${orgId} is a real company, "${company.name}". This only removes data under an ID that no company has.`);

	const found: Leftover[] = [];
	for (const binding of DATABASES) {
		await inDatabase(binding, async (client) => {
			await setCompany(client, orgId);
			for (const table of COMPANY_TABLES) {
				// `table` comes from the fixed list above, never from input.
				const rows = await count(client, `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, orgId);
				if (rows > 0) found.push({ binding, table, rows });
			}
		});
	}
	return found;
}

export const totalRows = (leftovers: Leftover[]): number => leftovers.reduce((sum, { rows }) => sum + rows, 0);

/** Deletes exactly what findLeftovers() showed. `expected` is the total it showed: any other number stops it. */
export async function removeLeftovers(inDatabase: InDatabase, find: FindCompany, orgId: string, expected: number): Promise<Leftover[]> {
	const leftovers = await findLeftovers(inDatabase, find, orgId);
	const total = totalRows(leftovers);
	if (total !== expected) throw new Error(`${orgId} has ${total} rows, not ${expected}. Look at the preview again.`);

	for (const binding of DATABASES) {
		const here = leftovers.filter((l) => l.binding === binding);
		if (here.length === 0) continue;
		await inDatabase(binding, async (client) => {
			await setCompany(client, orgId);
			for (const { table, rows } of here) {
				const deleted = await count(client, `WITH gone AS (DELETE FROM ${table} WHERE org_id = $1 RETURNING 1) SELECT count(*)::int AS n FROM gone`, orgId);
				// Thrown inside the transaction, so this database is left as it was.
				if (deleted !== rows) throw new Error(`${table} had ${deleted} rows, not ${rows}, so this database was left as it was.`);
			}
		});
	}
	return leftovers;
}
