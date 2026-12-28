import { existsSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { connectorUrl, ensureDatabase, migrateDatabase, neonFromEnv, resetConnectorPassword } from "../scripts/db-node.ts";
import { assertRoomForBranch, newTestBranchName, staleTestBranches, TEST_PARENT_BRANCH } from "../scripts/neon.ts";
import { LOCAL_ENTERPRISE_DATABASE } from "../scripts/tenant-databases.ts";

/**
 * Runs once per `npm test`, in Node, before any test file. It gives the run a
 * real Postgres database of its own, so tests catch wrong SQL that a mock
 * would let through:
 *
 * 1. delete test branches left behind by a run that crashed (only branches the
 *    guard in scripts/neon.ts accepts: test-run-<time>-<random>);
 * 2. check the project has room for one more branch (the free plan allows 10);
 * 3. make test-run-<time>-<random> from the empty production branch, set to
 *    expire on its own in two hours in case cleanup never runs;
 * 4. add a second database to it, to stand in for the enterprise company's, and
 *    apply every migration to both from scratch, so a broken migration fails;
 * 5. give stockroom_connector a password, and hand the Worker under test a URL
 *    for each database behind its two Hyperdrive bindings (vitest.config.ts);
 * 6. after the last test, delete the branch, again through the guard.
 *
 * production itself is only ever read (as the parent), never migrated. The real
 * enterprise project is never touched, so tests need neither its key nor a
 * second branch. Live, the two databases share nothing. Here they share a
 * compute and a role, so these tests prove the routing, not that separation.
 */

declare module "vitest" {
	export interface ProvidedContext {
		/** stockroom_connector's pooled URL on this run's branch, for the HYPERDRIVE binding. */
		connectorUrl: string;
		/** The same role on the second database, for the HYPERDRIVE_ENTERPRISE binding. */
		enterpriseConnectorUrl: string;
		/** The owner's direct URL on each, to set tests up and check what is really there. */
		ownerDatabaseUrl: string;
		enterpriseOwnerDatabaseUrl: string;
	}
}

const ENV_FILE = ".env.neon";

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	if (!existsSync(ENV_FILE)) {
		throw new Error(
			`Tests need a Neon branch of their own. Copy .env.neon.example to ${ENV_FILE} in step-08-semantic-search-pgvector and fill in NEON_API_KEY and NEON_PROJECT_ID.`,
		);
	}
	process.loadEnvFile(ENV_FILE);
	const api = neonFromEnv();
	const now = new Date();

	for (const stale of staleTestBranches(await api.listBranches(), now)) {
		console.log(`Deleting stale test branch ${stale.name}`);
		await api.deleteTestBranch(stale.id);
	}

	const branches = await api.listBranches();
	assertRoomForBranch(branches);
	const parent = branches.find((b) => b.name === TEST_PARENT_BRANCH);
	if (!parent) throw new Error(`No Neon branch named "${TEST_PARENT_BRANCH}" to make test branches from.`);

	const branch = await api.createTestBranch(newTestBranchName(now), parent.id, now);
	console.log(`Test database: Neon branch ${branch.name}`);
	try {
		const ownerUrl = await api.ownerConnectionString(branch.id);
		const enterpriseOwnerUrl = await ensureDatabase(ownerUrl, LOCAL_ENTERPRISE_DATABASE);
		// One after the other: both create the same roles, which belong to the branch.
		await migrateDatabase(ownerUrl, () => {});
		await migrateDatabase(enterpriseOwnerUrl, () => {});
		const password = await resetConnectorPassword(ownerUrl);
		project.provide("ownerDatabaseUrl", ownerUrl);
		project.provide("enterpriseOwnerDatabaseUrl", enterpriseOwnerUrl);
		project.provide("connectorUrl", connectorUrl(ownerUrl, password, "pooled"));
		project.provide("enterpriseConnectorUrl", connectorUrl(enterpriseOwnerUrl, password, "pooled"));
	} catch (error) {
		await api.deleteTestBranch(branch.id);
		throw error;
	}

	return async () => {
		await api.deleteTestBranch(branch.id);
		console.log(`Deleted test branch ${branch.name}`);
	};
}
