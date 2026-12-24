import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { connectorUrl, migratableBranch, neonFromEnv, PRODUCTION_BRANCH, resetConnectorPassword } from "./db-node.ts";

/**
 * npm run hyperdrive:create
 *
 * Run this yourself, once, in your own terminal: the request holds a database
 * password. It gives stockroom_connector on the step-07 branch a new random
 * password, creates the Hyperdrive config with it, and prints only the
 * config's ID, which isn't a secret and goes in cloudflare.config.ts.
 *
 * Why a script and not a typed command: nobody has to see or paste the
 * password, and Windows PowerShell can't strip the quotes out of the JSON.
 *
 * Query caching is off. Hyperdrive's cache matches on the SQL and its
 * parameters, and can't see which company the transaction was set to, so it
 * could hand one company the rows it saved for another.
 */

const CONFIG_NAME = "learn-mcp-step-07";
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
const same = existing.find((c) => c.name === CONFIG_NAME);
if (same) throw new Error(`Hyperdrive config "${CONFIG_NAME}" already exists (ID ${same.id}). Nothing was changed.`);

const api = neonFromEnv();
const branch = await migratableBranch(api, PRODUCTION_BRANCH);
const ownerUrl = await api.ownerConnectionString(branch.id);
const password = await resetConnectorPassword(ownerUrl);
// Neon's direct host, not its pooler: Hyperdrive does the pooling itself.
const url = new URL(connectorUrl(ownerUrl, password, "direct"));

const created = cf(
	[
		"hyperdrive",
		"create",
		"--body",
		JSON.stringify({
			name: CONFIG_NAME,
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

console.log(`Created Hyperdrive config "${CONFIG_NAME}" for Neon branch "${branch.name}", with query caching off.`);
console.log(`ID: ${created.id}`);
console.log("Give this ID to Claude for cloudflare.config.ts. The password was not shown or saved.");
