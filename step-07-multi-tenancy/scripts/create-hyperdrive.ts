import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { DatabaseBinding } from "../src/tenant/route.ts";
import { connectorUrl, PRODUCTION_BRANCH, resetConnectorPassword } from "./db-node.ts";
import { tenantDatabase } from "./tenant-databases.ts";

/**
 * npm run hyperdrive:create -- --database shared
 * npm run hyperdrive:create -- --database enterprise
 *
 * Run this yourself, once per database, in your own terminal: the request
 * holds a database password. It gives stockroom_connector on that database's
 * step-07 branch a new random password, creates the Hyperdrive config with it
 * (`npx cf hyperdrive create`), and prints only the config's ID, which isn't a
 * secret and goes in cloudflare.config.ts. Run `npm run db:migrate` first: the
 * migrations make the role.
 *
 * Why a script and not a typed command: nobody has to see or paste the
 * password, and Windows PowerShell can't strip the quotes out of the JSON.
 *
 * Query caching is off. Hyperdrive's cache matches on the SQL and its
 * parameters, and can't see which company the transaction was set to, so it
 * could hand one company the rows it saved for another.
 */

const CONFIGS: Record<string, { name: string; binding: DatabaseBinding }> = {
	shared: { name: "learn-mcp-step-07", binding: "HYPERDRIVE" },
	enterprise: { name: "learn-mcp-step-07-enterprise", binding: "HYPERDRIVE_ENTERPRISE" },
};

const { values } = parseArgs({ options: { database: { type: "string" } } });
const config = CONFIGS[values.database ?? ""];
if (!config) throw new Error("Say which database: -- --database shared, or -- --database enterprise");

const CF = join(import.meta.dirname, "..", "node_modules", "cf", "bin", "cf");

/** Runs cf without a shell, so nothing re-reads the JSON's quotes. */
function cf(args: string[], secret?: string): unknown {
	const result = spawnSync(process.execPath, [CF, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	if (result.status !== 0) {
		const output = `${result.stdout}\n${result.stderr}`;
		throw new Error(`cf ${args.slice(0, 2).join(" ")} failed:\n${secret ? output.replaceAll(secret, "<hidden>") : output}`);
	}
	return JSON.parse(result.stdout);
}

// Checked before the password changes: a new password would cut off a config that is in use.
const existing = cf(["hyperdrive", "list"]) as { id: string; name: string }[];
const same = existing.find((c) => c.name === config.name);
if (same) throw new Error(`Hyperdrive config "${config.name}" already exists (ID ${same.id}). Nothing was changed.`);

const { ownerUrl, name: databaseName, branch } = await tenantDatabase(PRODUCTION_BRANCH, config.binding);
const password = await resetConnectorPassword(ownerUrl);
// Neon's direct host, not its pooler: Hyperdrive does the pooling itself.
const url = new URL(connectorUrl(ownerUrl, password, "direct"));

const created = cf(
	[
		"hyperdrive",
		"create",
		"--body",
		JSON.stringify({
			name: config.name,
			origin: {
				scheme: "postgres",
				host: url.hostname,
				port: 5432,
				database: url.pathname.slice(1),
				user: url.username,
				password,
			},
			caching: { disabled: true },
		}),
	],
	password,
) as { id: string };

console.log(`Created Hyperdrive config "${config.name}" for ${databaseName}, branch "${branch}", with query caching off.`);
console.log(`ID: ${created.id}`);
console.log("Give this ID to Claude for cloudflare.config.ts. The password was not shown or saved.");
