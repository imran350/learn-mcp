import { existsSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { connectorUrl, migrateBranch, neonFromEnv, resetConnectorPassword } from "../scripts/db-node.ts";
import { assertRoomForBranch, newTestBranchName, staleTestBranches, TEST_PARENT_BRANCH } from "../scripts/neon.ts";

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
 * 4. apply every migration to it from scratch, so a broken migration fails;
 * 5. give stockroom_connector a password on it, and hand the Worker under test
 *    that URL behind its HYPERDRIVE binding (vitest.config.ts);
 * 6. after the last test, delete the branch, again through the guard.
 *
 * production itself is only ever read (as the parent), never migrated.
 */

declare module "vitest" {
	export interface ProvidedContext {
		/** stockroom_connector's pooled URL on this run's branch, for the HYPERDRIVE binding. */
		connectorUrl: string;
		/** The owner's direct URL on this run's branch, for the runner tests only. */
		ownerDatabaseUrl: string;
	}
}

const ENV_FILE = ".env.neon";

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	if (!existsSync(ENV_FILE)) {
		throw new Error(
			`Tests need a Neon branch of their own. Copy .env.neon.example to ${ENV_FILE} in step-06-neon-production and fill in NEON_API_KEY and NEON_PROJECT_ID.`,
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
		await migrateBranch(ownerUrl, () => {});
		project.provide("ownerDatabaseUrl", ownerUrl);
		project.provide("connectorUrl", connectorUrl(ownerUrl, await resetConnectorPassword(ownerUrl), "pooled"));
	} catch (error) {
		await api.deleteTestBranch(branch.id);
		throw error;
	}

	return async () => {
		await api.deleteTestBranch(branch.id);
		console.log(`Deleted test branch ${branch.name}`);
	};
}
