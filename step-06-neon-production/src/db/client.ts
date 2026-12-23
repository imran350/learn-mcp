import { env } from "cloudflare:workers";
import { Client } from "pg";
import { pgTypes } from "../../db/pg-types.ts";
import type { Caller } from "../auth/caller.ts";

/**
 * The ONE place the Worker talks to Neon. Tools never import pg: they call
 * withDb() and get a small TenantDb, so Hyperdrive and row-level
 * security (both later in this step) change this file and not every tool.
 *
 * One connection per call, closed when the call ends. Nothing is kept in the
 * Worker's memory between requests: an isolate serves many requests at once,
 * and a shared connection would mix them up.
 */

export interface TenantDb {
	/** The caller's company, from the verified token, never from tool input. */
	readonly orgId: string;
	/**
	 * Runs one fixed query on business tables. $1 is always the caller's
	 * company, filled in here so no tool can forget it or pass another one;
	 * `params` are $2 onwards. SQL that doesn't filter on `org_id = $1` is
	 * refused. That catches a forgotten filter, not a wrong one: the
	 * cross-company tests (and row-level security, later in this step) cover the rest.
	 */
	companyQuery<Row extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Row[]>;
	/** For queries with no company data in them, such as the table definitions. */
	query<Row extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<Row[]>;
}

// Keeps a tool call from hanging on a slow network or a slow query.
const CONNECT_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 10_000;

export async function withDb<T>(caller: Pick<Caller, "orgId">, run: (db: TenantDb) => Promise<T>): Promise<T> {
	if (!env.DATABASE_URL) {
		throw new Error("DATABASE_URL is not set. Locally, run `npm run db:reader-password -- --branch step-06-dev`.");
	}
	const client = new Client({
		connectionString: env.DATABASE_URL,
		connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
		query_timeout: QUERY_TIMEOUT_MS,
		// Dates come back as "2026-01-02", not a JS Date that can shift a day.
		types: pgTypes,
	});
	// Without a listener, a connection Neon drops (idle timeout, a restart)
	// emits an "error" event nobody handles, which crashes the request as an
	// unhandled error. With it, the drop is logged and the query that was
	// waiting fails normally, so the tool returns a clear error.
	client.on("error", (error) => console.error("Neon connection error", error.message));

	const query = async <Row extends Record<string, unknown>>(sql: string, params: unknown[]) =>
		(await client.query<Row>(sql, params)).rows;

	await client.connect();
	try {
		return await run({
			orgId: caller.orgId,
			query,
			companyQuery: async <Row extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
				if (!/\borg_id = \$1(?!\d)/.test(sql)) throw new Error("A company query must filter on org_id = $1.");
				return query<Row>(sql, [caller.orgId, ...params]);
			},
		});
	} finally {
		await client.end().catch((error: unknown) => console.error("Closing the Neon connection failed", error));
	}
}
