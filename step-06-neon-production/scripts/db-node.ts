import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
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

/**
 * Gives stockroom_reader a new random password (which also lets it log in) and
 * returns its POOLED connection string for the Worker. Any earlier password
 * for this branch stops working.
 */
export async function resetReaderPassword(ownerUrl: string): Promise<string> {
	// 32 random bytes: far above Neon's 60-bit minimum. base64url has only
	// letters, digits, - and _, so it is safe inside the SQL string below.
	const password = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
	const client = await connect(ownerUrl);
	try {
		const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_reader'");
		if (rows.length === 0) throw new Error("stockroom_reader doesn't exist yet. Run the migrations on this branch first.");
		// ALTER ROLE can't take a $1 parameter, so the password is in the text.
		await client.query(`ALTER ROLE stockroom_reader WITH LOGIN PASSWORD '${password}'`);
	} finally {
		await client.end();
	}
	return readerUrl(ownerUrl, password);
}

/** The owner's URL with the reader's name and password, on Neon's pooler host. */
export function readerUrl(ownerUrl: string, password: string): string {
	const url = new URL(ownerUrl);
	url.username = "stockroom_reader";
	url.password = password;
	// ep-name-123.region.aws.neon.tech -> ep-name-123-pooler.region.aws.neon.tech
	const [endpoint, ...rest] = url.hostname.split(".");
	if (endpoint && !endpoint.endsWith("-pooler")) url.hostname = [`${endpoint}-pooler`, ...rest].join(".");
	return url.toString();
}

/**
 * Makes both secrets the deployed Worker needs and writes them to `file`,
 * without printing either. Used only by `npm run deploy:secrets`.
 *
 * The file holds JSON, whatever its name. `cf deploy --secrets-file` reads
 * JSON exactly as written, but in a .env file it lets environment variables
 * in the terminal override the values.
 */
export async function writeDeploySecrets(ownerUrl: string, file: string): Promise<void> {
	// Checked before the password changes, so a refused run changes nothing.
	if (existsSync(file)) throw new Error(`${file} already exists. Deploy with it, or delete it, then run this again.`);

	const databaseUrl = await resetReaderPassword(ownerUrl);
	if (new URL(databaseUrl).searchParams.get("sslmode") !== "verify-full") throw new Error("The connection string must use sslmode=verify-full.");

	// Prove the new connection string works before anyone deploys it.
	const client = await connect(databaseUrl);
	try {
		const { rows } = await client.query("SELECT current_user AS who");
		if (rows[0]?.who !== "stockroom_reader") throw new Error("The new connection string didn't sign in as stockroom_reader.");
	} finally {
		await client.end();
	}

	// 32 random bytes: 43 characters.
	const authSecret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
	const secrets = { BETTER_AUTH_SECRET: authSecret, DATABASE_URL: databaseUrl };
	// "wx" refuses to overwrite; 0o600 is owner-only where the system supports it.
	await writeFile(file, `${JSON.stringify(secrets, null, 2)}\n`, { flag: "wx", mode: 0o600 });
}

/** The --branch argument, looked up in Neon and checked: never production or an earlier step's. */
export async function migratableBranch(api: NeonApi, name: string | undefined): Promise<Branch> {
	if (!name) throw new Error("Say which Neon branch, for example: -- --branch step-06-dev");
	const branch = await api.findBranch(name);
	assertMigratableBranch(branch);
	return branch;
}
