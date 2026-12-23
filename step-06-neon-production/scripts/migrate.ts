import { parseArgs } from "node:util";
import { migrateBranch, migratableBranch, neonFromEnv } from "./db-node.ts";

/**
 * npm run db:migrate -- --branch step-06-dev
 *
 * Applies db/migrations/*.sql, in order, to one Neon branch, as its owner.
 * The branch is named, not pasted: the script looks it up with the Neon API
 * (key and project ID from .env.neon) and refuses the empty production
 * branch. The connection string comes from the API and is never printed.
 */

const { values } = parseArgs({ options: { branch: { type: "string" } } });
const api = neonFromEnv();
const branch = await migratableBranch(api, values.branch);

console.log(`Migrating Neon branch "${branch.name}" (${branch.id})...`);
const applied = await migrateBranch(await api.ownerConnectionString(branch.id), (line) => console.log(`  ${line}`));
console.log(applied.length === 0 ? "Nothing to apply: the branch is up to date." : `Done: ${applied.length} applied.`);
