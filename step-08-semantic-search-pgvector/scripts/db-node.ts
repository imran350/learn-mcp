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

/** The Neon projects, and where each one's key and ID are in .env.neon. */
const PROJECTS = {
	/** learn-mcp: the shared database, and every test and local database. */
	shared: { key: "NEON_API_KEY", id: "NEON_PROJECT_ID" },
	/** learn-mcp-enterprise: only the enterprise company's live database. */
	enterprise: { key: "NEON_ENTERPRISE_API_KEY", id: "NEON_ENTERPRISE_PROJECT_ID" },
} as const;
export type NeonProject = keyof typeof PROJECTS;

export function neonFromEnv(project: NeonProject = "shared"): NeonApi {
	const names = PROJECTS[project];
	const apiKey = process.env[names.key];
	const projectId = process.env[names.id];
	if (!apiKey || !projectId) {
		throw new Error(`Set ${names.key} and ${names.id} in step-08-semantic-search-pgvector/.env.neon (see .env.neon.example).`);
	}
	// The same ID twice would put the enterprise company back beside everyone else, unnoticed.
	if (project === "enterprise" && projectId === process.env[PROJECTS.shared.id]) {
		throw new Error(`${names.id} is the same project as ${PROJECTS.shared.id}. The enterprise company needs a project of its own.`);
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

/** The same server and login, another database on it. */
export function withDatabase(ownerUrl: string, database: string): string {
	const url = new URL(ownerUrl);
	url.pathname = `/${database}`;
	return url.toString();
}

/** Makes a second database on a branch, for tests and local development. Returns its owner URL. */
export async function ensureDatabase(ownerUrl: string, database: string): Promise<string> {
	// CREATE DATABASE can't take a $1 parameter, so the name must be plain.
	if (!/^[a-z_]{1,63}$/.test(database)) throw new Error(`"${database}" isn't a plain database name.`);
	const client = await connect(ownerUrl);
	try {
		const { rows } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
		if (rows.length === 0) await client.query(`CREATE DATABASE ${database}`);
	} finally {
		await client.end();
	}
	return withDatabase(ownerUrl, database);
}

/** Applies every migration to one database, as its owner, over a direct connection. */
export async function migrateDatabase(ownerUrl: string, log: (line: string) => void): Promise<string[]> {
	const client = await connect(ownerUrl);
	try {
		return (await runMigrations(client, await readMigrationFiles(), log)).applied;
	} finally {
		await client.end();
	}
}

/** The branch the deployed server uses, through Hyperdrive. */
export const PRODUCTION_BRANCH = "step-08";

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
	if (!name) throw new Error("Say which Neon branch, for example: -- --branch step-08-dev");
	const branch = await api.findBranch(name);
	assertMigratableBranch(branch);
	return branch;
}
