import { parseArgs } from "node:util";
import { safeDbError } from "../db/safe-error.ts";
import { countRows, seedCompany } from "../db/seed.ts";
import { connect, migratableBranch, neonFromEnv } from "./db-node.ts";

/**
 * npm run db:seed -- --branch step-07-dev --org <your companyId>
 *
 * Copies the demo company's sample sales into your own company. Get the
 * companyId by asking Claude or ChatGPT to call who_am_i. It is an ID, not a
 * secret. Safe to run twice: a company that already has data is left alone.
 *
 * The script can't check that the company exists, because companies live in
 * D1, so copy the ID exactly.
 */

const { values } = parseArgs({ options: { branch: { type: "string" }, org: { type: "string" } } });
if (!values.org) throw new Error("Say which company, for example: -- --branch step-07-dev --org <companyId from who_am_i>");

const api = neonFromEnv();
const branch = await migratableBranch(api, values.branch);
const client = await connect(await api.ownerConnectionString(branch.id));
try {
	await client.query("BEGIN");
	const seeded = await seedCompany(client, values.org);
	const counts = await countRows(client, values.org);
	await client.query("COMMIT");
	console.log(seeded ? `Copied the demo data into ${values.org} on "${branch.name}":` : `${values.org} already has data on "${branch.name}", so nothing was changed:`);
	console.table(counts);
} catch (error) {
	await client.query("ROLLBACK");
	throw new Error(`Nothing was copied: ${safeDbError(error)}`);
} finally {
	await client.end();
}
