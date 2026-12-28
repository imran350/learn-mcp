import { parseArgs } from "node:util";
import { authDatabase } from "./auth-db.ts";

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
 * another address. A real product sends a link instead (step 07's TENANCY.md, section 5).
 *
 * --remote changes the live sign-in database, --local the one `npm run dev` uses.
 */

const { values } = parseArgs({ options: { email: { type: "string" }, remote: { type: "boolean" }, local: { type: "boolean" } } });
// Better Auth stores addresses in lower case.
const email = values.email?.trim().toLowerCase();
if (!email?.includes("@")) throw new Error("Say whose address, for example: -- --email person@example.com --remote");
if (Boolean(values.remote) === Boolean(values.local)) throw new Error("Say which database: --remote for the live one, or --local.");

const where = values.local ? "local" : "live";
// The address is unique, so this changes one user or none.
const changed = await authDatabase(where)(
	`UPDATE "user" SET "emailVerified" = 1, "updatedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "email" = ? RETURNING "id"`,
	[email],
);
if (changed.length === 0) throw new Error(`Nobody has signed up as ${email} in the ${where} sign-in database, so nothing was changed.`);
console.log(`Verified: ${email} in the ${where} sign-in database. They can now accept invitations.`);
