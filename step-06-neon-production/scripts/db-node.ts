import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { type Migration, runMigrations } from "../db/migrate.ts";
import { pgTypes } from "../db/pg-types.ts";
import { assertMigratableBranch, type Branch, NeonApi } from "./neon.ts";

/**
 * Node-only helpers shared by `npm run db:*` and the test setup. Nothing here
 * prints a connection string or password: they hold secrets.
 */

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");

export async function readMigrationFiles(): Promise<Migration[]> {
	const names = (await readdir(MIGRATIONS_DIR)).filter((n) => n.endsWith(".sql"));
	return Promise.all(names.map(async (name) => ({ name, sql: await readFile(join(MIGRATIONS_DIR, name), "utf8") })));
}

export function neonFromEnv(): NeonApi {
	const apiKey = process.env.NEON_API_KEY;
	const projectId = process.env.NEON_PROJECT_ID;
	if (!apiKey || !projectId) {
		throw new Error("Set NEON_API_KEY and NEON_PROJECT_ID in step-06-neon-production/.env.neon (see .env.neon.example).");
	}
	return new NeonApi(apiKey, projectId);
}

/** Opens a pg client with an error listener, so a dropped connection is logged, not fatal. */
export async function connect(connectionString: string): Promise<Client> {
	const client = new Client({ connectionString, connectionTimeoutMillis: 15_000, types: pgTypes });
	client.on("error", (error) => console.error("Neon connection error", error.message));
	await client.connect();
	return client;
}

/** Applies every migration to a branch, as its owner, over a direct connection. */
export async function migrateBranch(ownerUrl: string, log: (line: string) => void): Promise<string[]> {
	const client = await connect(ownerUrl);
	try {
		return (await runMigrations(client, await readMigrationFiles(), log)).applied;
	} finally {
		await client.end();
	}
}

/** The branch the deployed server uses, through Hyperdrive. */
export const PRODUCTION_BRANCH = "step-06";

/**
 * Gives stockroom_connector a new random password (which also lets it log in)
 * and returns it. Any earlier password for this branch stops working.
 */
export async function resetConnectorPassword(ownerUrl: string): Promise<string> {
	// 32 random bytes: far above Neon's 60-bit minimum. base64url has only
	// letters, digits, - and _, so it is safe inside the SQL string below.
	const password = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
	const client = await connect(ownerUrl);
	try {
		const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector'");
		if (rows.length === 0) throw new Error("stockroom_connector doesn't exist yet. Run the migrations on this branch first.");
		// ALTER ROLE can't take a $1 parameter, so the password is in the text.
		await client.query(`ALTER ROLE stockroom_connector WITH LOGIN PASSWORD '${password}'`);
	} finally {
		await client.end();
	}
	return password;
}

/**
 * The owner's URL with the connector's name and password.
 *
 * - "direct" is for Hyperdrive, which does its own pooling.
 * - "pooled" is for local runs and tests, which skip Hyperdrive's pool. Neon's
 *   pooler also lends a connection for one transaction at a time, so a company
 *   setting that outlived its transaction would show up there too.
 */
export function connectorUrl(ownerUrl: string, password: string, kind: "direct" | "pooled"): string {
	const url = new URL(ownerUrl);
	url.username = "stockroom_connector";
	url.password = password;
	// ep-name-123.region.aws.neon.tech -> ep-name-123-pooler.region.aws.neon.tech
	const [endpoint, ...rest] = url.hostname.split(".");
	if (kind === "pooled" && endpoint && !endpoint.endsWith("-pooler")) url.hostname = [`${endpoint}-pooler`, ...rest].join(".");
	return url.toString();
}

/** The --branch argument, looked up in Neon and checked: never production or an earlier step's. */
export async function migratableBranch(api: NeonApi, name: string | undefined): Promise<Branch> {
	if (!name) throw new Error("Say which Neon branch, for example: -- --branch step-06-dev");
	const branch = await api.findBranch(name);
	assertMigratableBranch(branch);
	return branch;
}
