import { parseArgs } from "node:util";
import { migrateAll } from "../db/migrate-all.ts";
import { migrateDatabase } from "./db-node.ts";
import { ALL_BINDINGS, tenantDatabase, type TenantDatabase } from "./tenant-databases.ts";

/**
 * npm run db:migrate -- --branch step-07-dev
 *
 * Applies db/migrations/*.sql, in order, to EVERY tenant database: the shared
 * one, then each dedicated one. It stops at the first failure. There is no way
 * to migrate only one, so they can't drift apart.
 *
 * - step-07 is the live server's: a branch of that name in each Neon project.
 * - step-07-dev is for `npm run dev`: two databases on one branch.
 *
 * The branch is named, not pasted: the script looks it up with the Neon API
 * (keys and project IDs from .env.neon) and refuses the empty production
 * branch and earlier steps' branches. No connection string is ever printed.
 */

const { values } = parseArgs({ options: { branch: { type: "string" } } });

// Finds every database before changing any: a missing key stops it here.
const databases: TenantDatabase[] = [];
for (const binding of ALL_BINDINGS) databases.push(await tenantDatabase(values.branch, binding, { create: true }));

const result = await migrateAll(
	databases.map(({ name, branch, ownerUrl }) => ({
		name,
		migrate: () => {
			console.log(`Migrating ${name}, Neon branch "${branch}"...`);
			return migrateDatabase(ownerUrl, (line) => console.log(`  ${line}`));
		},
	})),
);

for (const { name, applied } of result.done) console.log(`Done: ${name}. ${applied.length === 0 ? "Nothing to apply." : `${applied.length} applied.`}`);
if (result.failed) {
	console.error(`FAILED: ${result.failed.name}. ${result.failed.reason}`);
	for (const name of result.notStarted) console.error(`Not started: ${name}.`);
	console.error("Fix the cause and run this again. Each database applies only what it is missing.");
	process.exitCode = 1;
}
