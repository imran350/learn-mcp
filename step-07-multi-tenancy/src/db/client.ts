import { env } from "cloudflare:workers";
import { Client } from "pg";
import { pgTypes } from "../../db/pg-types.ts";
import { errorCode } from "../error-code.ts";
import type { TenantContext } from "../tenant/context.ts";
import { tenantName } from "../tenant/names.ts";

/**
 * The ONE place the Worker talks to Neon. Tools never import pg: they call
 * forTenant() and get a small TenantDb.
 *
 * The connection goes through Hyperdrive, which keeps a pool of connections
 * open near the database and lends one out for each transaction. So opening a
 * client per tool call is cheap, and many calls at once can't use up Neon's
 * connections. The next transaction on that connection may belong to another
 * company, which is why the company is set for one transaction only.
 */

export interface TenantDb {
	/** The caller's company, from the verified token, never from tool input. */
	readonly orgId: string;
	/**
	 * Runs one fixed query on business tables. $1 is always the caller's
	 * company, filled in here so no tool can forget it or pass another one;
	 * `params` are $2 onwards. SQL that doesn't filter on `org_id = $1` is
	 * refused. That catches a forgotten filter, not a wrong or partly missing
	 * one. Row-level security (0009) then still hides other companies' rows, and
	 * test/query-check.test.ts finds the mistake.
	 */
	companyQuery<Row extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Row[]>;
	/** Only for queries with no company data in them, such as the table definitions. */
	catalogQuery<Row extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Row[]>;
}

export interface TenantOptions {
	/** Allow writes. Without it Postgres itself refuses them, whatever the tool's SQL says. */
	write?: boolean;
}

// Long enough for a sleeping Neon database to wake up.
const CONNECT_TIMEOUT_MS = 10_000;
// Postgres stops a query that runs longer, freeing the pooled connection.
const STATEMENT_TIMEOUT_MS = 5_000;
// A backstop in the Worker, in case the network drops and Postgres's answer never arrives.
const QUERY_TIMEOUT_MS = 10_000;

/**
 * Runs one tool call's queries in ONE transaction, for the caller's company.
 *
 * set_config(..., true) lasts until the transaction ends, so the connection
 * goes back to Hyperdrive's pool with no company set. If `run` throws,
 * everything it wrote is rolled back.
 */
export async function forTenant<T>(
	ctx: Pick<TenantContext, "orgId"> & Partial<Pick<TenantContext, "requestId">>,
	run: (db: TenantDb) => Promise<T>,
	{ write = false }: TenantOptions = {},
): Promise<T> {
	const client = new Client({
		connectionString: env.HYPERDRIVE.connectionString,
		connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
		query_timeout: QUERY_TIMEOUT_MS,
		// Dates come back as "2026-01-02", not a JS Date that can shift a day.
		types: pgTypes,
	});
	// Without a listener, a dropped connection emits an "error" event nobody
	// handles, which crashes the request. With it, the drop is logged and the
	// waiting query fails normally, so the tool returns a clear error.
	//
	// On Workers, closing our own socket also emits an "error" a few milliseconds
	// later, on every call. By then the work is committed or has already failed,
	// so nothing is lost and it isn't logged.
	let closing = false;
	const logged = (error: unknown) => ({ company: tenantName(ctx), requestId: ctx.requestId, code: errorCode(error) });
	client.on("error", (error) => {
		if (!closing) console.error("Database connection dropped", logged(error));
	});

	const query = async <Row extends Record<string, unknown>>(sql: string, params: unknown[]) =>
		(await client.query<Row>(sql, params)).rows;

	await client.connect();
	try {
		await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
		try {
			// A parameter, never pasted into the SQL. SET can't take one; set_config can.
			await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)", [
				ctx.orgId,
				String(STATEMENT_TIMEOUT_MS),
			]);
			const result = await run({
				orgId: ctx.orgId,
				catalogQuery: (sql, params = []) => query(sql, params),
				companyQuery: async (sql, params = []) => {
					if (!/\borg_id = \$1(?!\d)/.test(sql)) throw new Error("A company query must filter on org_id = $1.");
					return query(sql, [ctx.orgId, ...params]);
				},
			});
			await client.query("COMMIT");
			return result;
		} catch (error) {
			// If the connection is gone this fails too, and Postgres rolls back by
			// itself. The first error is the one worth reporting.
			await client.query("ROLLBACK").catch(() => {});
			throw error;
		}
	} finally {
		closing = true;
		await client.end().catch((error: unknown) => console.error("Closing the database connection failed", logged(error)));
	}
}
