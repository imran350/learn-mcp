import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { connectorUrl, migratableBranch, neonFromEnv, PRODUCTION_BRANCH, resetConnectorPassword } from "./db-node.ts";

/**
 * npm run db:connector-password -- --branch step-07-dev
 *
 * Gives stockroom_connector on your dev branch a new random password and
 * writes its connection string to the git-ignored .env, for `npm run dev`.
 * The password goes straight from this script into that file: it is never
 * printed, so it never ends up in a terminal log or a chat.
 *
 * It must be .env, not .dev.vars: `cf dev` reads a Hyperdrive binding's local
 * connection string only from .env or the terminal's environment.
 */

const FILE = ".env";
const NAME = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const NOTE = "# stockroom_connector on Neon branch";

const { values } = parseArgs({ options: { branch: { type: "string" } } });
// A new password on the production branch would cut Hyperdrive off from it.
if (values.branch === PRODUCTION_BRANCH) throw new Error(`${PRODUCTION_BRANCH} is the live server's branch. Use step-07-dev here.`);

const api = neonFromEnv();
const branch = await migratableBranch(api, values.branch);
const ownerUrl = await api.ownerConnectionString(branch.id);
const url = connectorUrl(ownerUrl, await resetConnectorPassword(ownerUrl), "pooled");

// Replace an earlier value (and its comment), keeping every other line.
const lines = existsSync(FILE)
	? readFileSync(FILE, "utf8")
			.split(/\r?\n/)
			.filter((l) => !l.startsWith(`${NAME}=`) && !l.startsWith(NOTE))
	: [];
while (lines.at(-1) === "") lines.pop();
lines.push(`${NOTE} ${branch.name}, written by npm run db:connector-password`, `${NAME}=${url}`, "");
writeFileSync(FILE, lines.join("\n"), { mode: 0o600 });

console.log(`Wrote the local Hyperdrive connection string for branch "${branch.name}" to ${FILE} (the value is not shown).`);
