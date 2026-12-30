import { DEMO_ORG, setCompany } from "./company.ts";
import { safeDbError } from "./safe-error.ts";

/**
 * The migration runner: applies the numbered SQL files in db/migrations/ in
 * order, once each, and records which ones ran.
 *
 * Why our own and not a migration library: it's about 100 lines you can read,
 * it runs plain SQL files (exactly what you write while normalizing), and it
 * adds no dependency between you and the SQL. Step 7 runs it across every
 * tenant database, which is a loop around runMigrations().
 *
 * This file only needs something with a pg-style query() method, so the same
 * code runs from `npm run db:migrate` (Node), the test setup (Node) and the
 * runner tests (Workers runtime).
 *
 * Rules it enforces, before running anything:
 * - file names are 0001_snake_case.sql, with no number used twice;
 * - an applied file is never edited (its SHA-256 checksum must still match)
 *   and never deleted, because databases that ran it would differ from new ones;
 * - a new file can't be numbered before one that already ran.
 */

export interface Migration {
	name: string;
	sql: string;
}

export interface SqlClient {
	query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface MigrationResult {
	applied: string[];
	alreadyApplied: string[];
}

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

// Any fixed number: two runners that take this lock can't migrate at once.
// pg_advisory_lock belongs to a session, so use a direct connection, not the
// pooled one (the pooler may hand each statement a different session).
const LOCK_KEY = 5_0505;

export async function checksum(sql: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sql));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Checks the names and sorts the files by number. Throws on a bad set. */
export function orderMigrations(migrations: Migration[]): Migration[] {
	const seen = new Map<string, string>();
	for (const { name } of migrations) {
		const number = FILE_NAME.exec(name)?.[1];
		if (!number) throw new Error(`Migration "${name}" must be named like 0001_create_customers.sql.`);
		const other = seen.get(number);
		if (other) throw new Error(`Migrations "${other}" and "${name}" share the number ${number}.`);
		seen.set(number, name);
	}
	return [...migrations].sort((a, b) => a.name.localeCompare(b.name));
}

export async function runMigrations(
	client: SqlClient,
	migrations: Migration[],
	log: (line: string) => void = () => {},
): Promise<MigrationResult> {
	const ordered = orderMigrations(migrations);
	await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
	try {
		await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
			name text PRIMARY KEY,
			checksum text NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`);
		const { rows } = await client.query("SELECT name, checksum FROM public.schema_migrations ORDER BY name");
		const done = new Map(rows.map((r) => [String(r.name), String(r.checksum)]));

		// Check everything first, so a bad set changes nothing.
		const files = new Map(ordered.map((m) => [m.name, m]));
		for (const name of done.keys()) {
			if (!files.has(name)) throw new Error(`Migration "${name}" already ran here but its file is gone. Restore it.`);
		}
		for (const m of ordered) {
			const recorded = done.get(m.name);
			if (recorded !== undefined && recorded !== (await checksum(m.sql))) {
				throw new Error(`Migration "${m.name}" was edited after it ran. Put it back and add a new numbered file instead.`);
			}
		}
		const lastDone = [...done.keys()].sort().at(-1);
		const pending = ordered.filter((m) => !done.has(m.name));
		const early = pending.find((m) => lastDone !== undefined && m.name < lastDone);
		if (early) throw new Error(`Migration "${early.name}" is numbered before "${lastDone}", which already ran. Give it a higher number.`);

		const result: MigrationResult = { applied: [], alreadyApplied: ordered.filter((m) => done.has(m.name)).map((m) => m.name) };
		for (const m of pending) {
			// One transaction per file: it applies completely or not at all.
			await client.query("BEGIN");
			try {
				// Any rows a file adds are the demo company's. A file that must change
				// every company's rows sets each company in turn itself.
				await setCompany(client, DEMO_ORG);
				// No values, so pg uses the simple protocol and a file may hold many statements.
				await client.query(m.sql);
				await client.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [m.name, await checksum(m.sql)]);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw new Error(`Migration "${m.name}" failed and was rolled back: ${safeDbError(error)}`);
			}
			result.applied.push(m.name);
			log(`applied ${m.name}`);
		}
		return result;
	} finally {
		await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
	}
}
