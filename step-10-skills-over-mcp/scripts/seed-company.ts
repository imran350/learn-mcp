import { parseArgs } from "node:util";
import { SAMPLE_PLAYBOOKS, type SamplePlaybook } from "../db/sample-playbooks.ts";
import { safeDbError } from "../db/safe-error.ts";
import { loadSampleData } from "../db/tenant-route.ts";
import { companiesOn } from "./auth-db.ts";
import { databaseName, inDatabaseOn } from "./tenant-databases.ts";

/**
 * npm run db:seed -- --branch step-10-dev --org <your companyId> --playbook company-a
 *
 * Copies the demo company's sample sales into your own company, in that
 * company's OWN database: the script reads its tier from the tenants table, as
 * the server does. For an enterprise company, run `npm run tenant:set-tier` first.
 *
 * Get the companyId by asking Claude or ChatGPT to call who_am_i. It is an ID,
 * not a secret. Safe to run twice: a company that already has data is left alone.
 *
 * --playbook says which sample playbook the company gets, if it has none yet:
 * company-a or company-b (db/sample-playbooks.ts). Use the same one as for its
 * policies in `npm run embed`, and give each company a different one.
 *
 * It looks the company up in the sign-in database (D1) first, and refuses an ID
 * that no company has.
 */

const { values } = parseArgs({ options: { branch: { type: "string" }, org: { type: "string" }, playbook: { type: "string" } } });
const { branch, org, playbook } = values;
const isSample = (name: string | undefined): name is SamplePlaybook => name !== undefined && Object.hasOwn(SAMPLE_PLAYBOOKS, name);
if (!org) throw new Error("Say which company, for example: -- --branch step-10-dev --org <companyId from who_am_i> --playbook company-a");
if (!isSample(playbook)) throw new Error(`Say which sample playbook it gets: --playbook ${Object.keys(SAMPLE_PLAYBOOKS).join(" or --playbook ")}`);

try {
	const { name, binding, seeded, counts, playbookAdded } = await loadSampleData(inDatabaseOn(branch), companiesOn(branch), org, playbook);
	const where = `${databaseName(branch, binding)}, branch "${branch}"`;
	console.log(seeded ? `Copied the demo data into ${name} (${org}) in ${where}:` : `${name} (${org}) already has data in ${where}, so its sales were left alone:`);
	console.table(counts);
	console.log(playbookAdded ? `Its playbook is the sample ${playbook}.` : "It already has a playbook, so that was left alone.");
} catch (error) {
	console.error(`Nothing was copied: ${safeDbError(error)}`);
	process.exitCode = 1;
}
