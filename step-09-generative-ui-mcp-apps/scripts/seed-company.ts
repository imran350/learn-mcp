import { parseArgs } from "node:util";
import { safeDbError } from "../db/safe-error.ts";
import { loadSampleData } from "../db/tenant-route.ts";
import { companiesOn } from "./auth-db.ts";
import { databaseName, inDatabaseOn } from "./tenant-databases.ts";

/**
 * npm run db:seed -- --branch step-09-dev --org <your companyId>
 *
 * Copies the demo company's sample sales into your own company, in that
 * company's OWN database: the script reads its tier from the tenants table, as
 * the server does. For an enterprise company, run `npm run tenant:set-tier` first.
 *
 * Get the companyId by asking Claude or ChatGPT to call who_am_i. It is an ID,
 * not a secret. Safe to run twice: a company that already has data is left alone.
 *
 * It looks the company up in the sign-in database (D1) first, and refuses an ID
 * that no company has.
 */

const { values } = parseArgs({ options: { branch: { type: "string" }, org: { type: "string" } } });
const { branch, org } = values;
if (!org) throw new Error("Say which company, for example: -- --branch step-09-dev --org <companyId from who_am_i>");

try {
	const { name, binding, seeded, counts } = await loadSampleData(inDatabaseOn(branch), companiesOn(branch), org);
	const where = `${databaseName(branch, binding)}, branch "${branch}"`;
	console.log(seeded ? `Copied the demo data into ${name} (${org}) in ${where}:` : `${name} (${org}) already has data in ${where}, so nothing was changed:`);
	console.table(counts);
} catch (error) {
	console.error(`Nothing was copied: ${safeDbError(error)}`);
	process.exitCode = 1;
}
