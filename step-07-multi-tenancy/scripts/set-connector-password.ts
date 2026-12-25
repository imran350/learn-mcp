import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { connectorUrl, PRODUCTION_BRANCH, resetConnectorPassword, withDatabase } from "./db-node.ts";
import { ALL_BINDINGS, tenantDatabase } from "./tenant-databases.ts";

/**
 * npm run db:connector-password -- --branch step-07-dev
 *
 * Gives stockroom_connector on your dev branch a new random password and
 * writes a connection string for each tenant database to the git-ignored .env,
 * for `npm run dev`. The password goes straight from this script into that
 * file: it is never printed, so it never ends up in a terminal log or a chat.
 *
 * It must be .env, not .dev.vars: `cf dev` reads a Hyperdrive binding's local
 * connection string only from .env or the terminal's environment.
 */

const FILE = ".env";
const PREFIX = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_";
const NOTE = "# stockroom_connector on Neon branch";

const { values } = parseArgs({ options: { branch: { type: "string" } } });
// A new password on the production branch would cut Hyperdrive off from it.
if (values.branch === PRODUCTION_BRANCH) throw new Error(`${PRODUCTION_BRANCH} is the live server's branch. Use step-07-dev here.`);

const databases = [];
for (const binding of ALL_BINDINGS) databases.push(await tenantDatabase(values.branch, binding));
const [shared] = databases;
if (!shared) throw new Error("There are no tenant databases.");

// Both databases are on one branch, and a role belongs to the branch, so one
// password opens both. That is only for local work: live, each has its own.
const url = connectorUrl(shared.ownerUrl, await resetConnectorPassword(shared.ownerUrl), "pooled");

// Replace earlier values (and their comment), keeping every other line.
const lines = existsSync(FILE)
	? readFileSync(FILE, "utf8")
			.split(/\r?\n/)
			.filter((l) => !ALL_BINDINGS.some((binding) => l.startsWith(`${PREFIX}${binding}=`)) && !l.startsWith(NOTE))
	: [];
while (lines.at(-1) === "") lines.pop();
lines.push(`${NOTE} ${shared.branch}, written by npm run db:connector-password`);
for (const { binding, ownerUrl } of databases) lines.push(`${PREFIX}${binding}=${withDatabase(url, new URL(ownerUrl).pathname.slice(1))}`);
writeFileSync(FILE, [...lines, ""].join("\n"), { mode: 0o600 });

console.log(`Wrote ${databases.length} local Hyperdrive connection strings for branch "${shared.branch}" to ${FILE} (the values are not shown).`);
