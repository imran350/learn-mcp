import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type AuthQuery, type FindCompany, findCompanyWith } from "../db/real-company.ts";

/**
 * The sign-in database (D1), for the operator scripts. It is reached with your
 * own Cloudflare sign-in, through `npx cf d1 raw`.
 */

const ROOT = join(import.meta.dirname, "..");

/** "live" is the deployed server's database, "local" the one `npm run dev` uses. */
export type Where = "live" | "local";

export function authDatabase(where: Where): AuthQuery {
	// Read from the Worker's config, so this can't point at another step's users.
	const databaseId = /AUTH_DB: bindings\.d1\(\{ id: "([0-9a-f-]{36})" \}\)/.exec(readFileSync(join(ROOT, "cloudflare.config.ts"), "utf8"))?.[1];
	if (!databaseId) throw new Error("Can't find the AUTH_DB database ID in cloudflare.config.ts.");

	return async (sql, params) => {
		const result = spawnSync(
			process.execPath,
			[
				join(ROOT, "node_modules", "cf", "bin", "cf"),
				"d1",
				// Not "query": that one can't reach the local database.
				"raw",
				databaseId,
				"--body",
				// The values are parameters, never pasted into the SQL.
				JSON.stringify({ sql, params }),
				...(where === "local" ? ["--local"] : []),
			],
			{ cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
		if (result.status !== 0) throw new Error(`cf d1 raw failed on the ${where} sign-in database:\n${result.stdout}\n${result.stderr}`);
		const [answer] = JSON.parse(result.stdout) as { results?: { rows?: unknown[][] } }[];
		const rows = answer?.results?.rows;
		// Never "no rows, then": that would read as "there is no such company".
		if (!Array.isArray(rows)) throw new Error(`cf gave an answer this script doesn't understand:\n${result.stdout}`);
		return rows;
	};
}

const BRANCHES: Record<string, Where> = { "step-08": "live", "step-08-dev": "local" };

/** Looks companies up in the sign-in database that goes with a Neon branch. */
export function companiesOn(branch: string | undefined): FindCompany {
	const where = BRANCHES[branch ?? ""];
	if (!where) throw new Error("Say which branch: -- --branch step-08 for the live server, or --branch step-08-dev for local development.");
	return findCompanyWith(authDatabase(where));
}
