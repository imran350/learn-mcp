import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

/**
 * npm run user:verify-email -- --email <address> --remote
 * npm run user:verify-email -- --email <address> --local
 *
 * Marks one user's email address as verified, by hand, because this server
 * sends no email. An invitation can only be accepted with a verified address.
 *
 * Run it ONLY after the person has told you, from that mailbox, that they made
 * this Stockroom account. Anyone can sign up with someone else's address, so
 * the account existing proves nothing, and neither does a message sent from
 * another address. A real product sends a link instead (TENANCY.md, section 5).
 *
 * --remote changes the live sign-in database, --local the one `npm run dev` uses.
 */

const { values } = parseArgs({ options: { email: { type: "string" }, remote: { type: "boolean" }, local: { type: "boolean" } } });
// Better Auth stores addresses in lower case.
const email = values.email?.trim().toLowerCase();
if (!email?.includes("@")) throw new Error("Say whose address, for example: -- --email person@example.com --remote");
if (Boolean(values.remote) === Boolean(values.local)) throw new Error("Say which database: --remote for the live one, or --local.");

const ROOT = join(import.meta.dirname, "..");
// Read from the Worker's config, so this can't point at another step's users.
const databaseId = /AUTH_DB: bindings\.d1\(\{ id: "([0-9a-f-]{36})" \}\)/.exec(readFileSync(join(ROOT, "cloudflare.config.ts"), "utf8"))?.[1];
if (!databaseId) throw new Error("Can't find the AUTH_DB database ID in cloudflare.config.ts.");

const result = spawnSync(
	process.execPath,
	[
		join(ROOT, "node_modules", "cf", "bin", "cf"),
		"d1",
		// Not "query": that one can't reach the local database.
		"raw",
		databaseId,
		"--body",
		JSON.stringify({
			// The address is a parameter, never pasted into the SQL. It is unique, so this changes one user or none.
			sql: `UPDATE "user" SET "emailVerified" = 1, "updatedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "email" = ? RETURNING "id"`,
			params: [email],
		}),
		...(values.local ? ["--local"] : []),
	],
	{ cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
if (result.status !== 0) throw new Error(`cf d1 raw failed, so check the user before trying again:\n${result.stdout}\n${result.stderr}`);

const [answer] = JSON.parse(result.stdout) as { results?: { rows?: unknown[][] } }[];
const changed = answer?.results?.rows?.length;
const where = values.local ? "local" : "live";
if (changed === 1) console.log(`Verified: ${email} in the ${where} sign-in database. They can now accept invitations.`);
else if (changed === 0) throw new Error(`Nobody has signed up as ${email} in the ${where} sign-in database, so nothing was changed.`);
else throw new Error(`cf gave an answer this script doesn't understand, so check the user by hand:\n${result.stdout}`);
