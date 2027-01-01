import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs tests inside the Workers runtime, reading cloudflare.config.ts.
// test/global-setup.ts runs first, in Node: it makes a Neon branch for this
// run and provides its connection strings, which the function below reads
// with inject() and hands to the Worker as bindings.
//
// This runs every test. `npm run test:unit` runs only those that need no network
// (vitest.unit.config.ts). They are two files, not two Vitest "projects", because
// with projects the Workers plugin loads the wrong version of the Postgres driver.
export default defineConfig({
	plugins: [
		cloudflareTest(async ({ inject }) => ({
			config: true,
			// Keeps the AI binding from connecting to Cloudflare, so no test can call the
			// real model, spend money or need a Cloudflare sign-in. Tests use the test
			// embedder instead (EMBEDDER in cloudflare.config.ts).
			remoteBindings: false,
			miniflare: {
				// stockroom_connector on this run's own Neon branch, never step-10.
				// Two databases on it, so a test can tell which one a call reached.
				hyperdrives: { HYPERDRIVE: inject("connectorUrl"), HYPERDRIVE_ENTERPRISE: inject("enterpriseConnectorUrl") },
				bindings: {
					// The auth schema, applied to the simulated D1 by test/setup.ts, so
					// tests sign in through the real Better Auth tables.
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
					// A fixed, test-only secret, so tests don't depend on a local
					// .dev.vars (CI has none). It signs nothing outside tests.
					BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000",
					// The branch owner on each database, to set tests up and to check
					// what is really there.
					TEST_OWNER_DATABASE_URL: inject("ownerDatabaseUrl"),
					TEST_ENTERPRISE_OWNER_DATABASE_URL: inject("enterpriseOwnerDatabaseUrl"),
				},
			},
		})),
	],
	test: {
		globalSetup: ["./test/global-setup.ts"],
		setupFiles: ["./test/setup.ts"],
	},
});
