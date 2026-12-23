import { tmpdir } from "node:os";
import { join } from "node:path";
import { migratableBranch, neonFromEnv, writeDeploySecrets } from "./db-node.ts";

/**
 * npm run deploy:secrets
 *
 * Run this yourself, in your own terminal, right before the FIRST deploy. It
 * writes the two secrets the deployed Worker needs to step05-secrets.env in
 * your temp folder ($env:TEMP), outside the repo:
 *
 * - BETTER_AUTH_SECRET: new and random;
 * - DATABASE_URL: stockroom_reader on the step-05 branch, pooled, verify-full.
 *
 * Neither value is printed, and .dev.vars is not touched: local development
 * stays on step-05-dev. Delete the file once the deploy has worked.
 *
 * Every run gives stockroom_reader a NEW password on step-05. Once the Worker
 * is live, that cuts it off from the database until you deploy the new file,
 * and the new BETTER_AUTH_SECRET signs everyone out.
 */

// Fixed on purpose: these secrets are for the deployed Worker only.
const BRANCH = "step-05";
const FILE = join(tmpdir(), "step05-secrets.env");

const api = neonFromEnv();
const branch = await migratableBranch(api, BRANCH);
await writeDeploySecrets(await api.ownerConnectionString(branch.id), FILE);

console.log(`Wrote BETTER_AUTH_SECRET and DATABASE_URL (Neon branch "${branch.name}") to ${FILE}. The values are not shown.`);
console.log("Next: deploy with --secrets-file, then delete the file.");
