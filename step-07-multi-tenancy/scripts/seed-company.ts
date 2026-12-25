import { parseArgs } from "node:util";
import { safeDbError } from "../db/safe-error.ts";
import { countRows, seedCompany } from "../db/seed.ts";
import { companyRoute } from "../db/tenant-route.ts";
import { bindingFor, SHARED_BINDING } from "../src/tenant/route.ts";
import { inTransaction, tenantDatabase } from "./tenant-databases.ts";

/**
 * npm run db:seed -- --branch step-07-dev --org <your companyId>
 *
 * Copies the demo company's sample sales into your own company, in that
 * company's OWN database: the script reads its tier from the tenants table, as
 * the server does. For an enterprise company, run `npm run tenant:set-tier` first.
 *
 * Get the companyId by asking Claude or ChatGPT to call who_am_i. It is an ID,
 * not a secret. Safe to run twice: a company that already has data is left alone.
 *
 * The script can't check that the company exists, because companies live in
 * D1, so copy the ID exactly.
 */

const { values } = parseArgs({ options: { branch: { type: "string" }, org: { type: "string" } } });
const { org } = values;
if (!org) throw new Error("Say which company, for example: -- --branch step-07-dev --org <companyId from who_am_i>");

const shared = await tenantDatabase(values.branch, SHARED_BINDING);
try {
	const route = await inTransaction(shared, (client) => companyRoute(client, org));
	const target = route.tier === "shared" ? shared : await tenantDatabase(values.branch, bindingFor(route));
	const { seeded, counts } = await inTransaction(target, async (client) => ({
		seeded: await seedCompany(client, org),
		counts: await countRows(client, org),
	}));
	const where = `${target.name}, branch "${target.branch}"`;
	console.log(seeded ? `Copied the demo data into ${org} in ${where}:` : `${org} already has data in ${where}, so nothing was changed:`);
	console.table(counts);
} catch (error) {
	throw new Error(`Nothing was copied: ${safeDbError(error)}`);
}
