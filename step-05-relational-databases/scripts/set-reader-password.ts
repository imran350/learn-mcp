import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { migratableBranch, neonFromEnv, resetReaderPassword } from "./db-node.ts";

/**
 * npm run db:reader-password -- --branch step-05-dev
 *
 * Gives the read-only stockroom_reader role on one branch a new random
 * password and writes its pooled connection string as DATABASE_URL into a
 * git-ignored file (.dev.vars by default, for `npm run dev`). The password
 * goes straight from this script into that file: it is never printed, so it
 * never ends up in a terminal log or a chat. Running it again replaces the
 * password, and the old connection string stops working.
 */

const { values } = parseArgs({
	options: {
		branch: { type: "string" },
		write: { type: "string", default: ".dev.vars" },
	},
});

// Only write the secret to a file git ignores (.dev.vars or .env.*), never
// to a file that could be committed, such as an .example file.
const target = values.write;
const name = basename(target);
const ignored = (name === ".dev.vars" || name.startsWith(".dev.vars.") || name.startsWith(".env.")) && !name.endsWith(".example");
if (!ignored) throw new Error(`Refusing to write a password to "${target}": use .dev.vars or a .env.* file, which git ignores.`);

const api = neonFromEnv();
const branch = await migratableBranch(api, values.branch);
const url = await resetReaderPassword(await api.ownerConnectionString(branch.id));

// Replace an earlier DATABASE_URL (and its comment), keeping every other line.
const NOTE = "# stockroom_reader on Neon branch";
const lines = existsSync(target)
	? readFileSync(target, "utf8")
			.split(/\r?\n/)
			.filter((l) => !l.startsWith("DATABASE_URL=") && !l.startsWith(NOTE))
	: [];
while (lines.at(-1) === "") lines.pop();
lines.push(`${NOTE} ${branch.name}, written by npm run db:reader-password`, `DATABASE_URL=${url}`, "");
writeFileSync(target, lines.join("\n"));

console.log(`Wrote DATABASE_URL for stockroom_reader on branch "${branch.name}" to ${target} (the value is not shown).`);
