import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs tests inside the Workers runtime, reading cloudflare.config.ts.
// test/global-setup.ts runs first, in Node: it makes a Neon branch for this
// run and provides its connection strings, which the function below reads
// with inject() and hands to the Worker as bindings.
export default defineConfig({
	plugins: [
		cloudflareTest(async ({ inject }) => ({
			config: true,
			miniflare: {
				// stockroom_connector on this run's own Neon branch, never step-06.
				hyperdrives: { HYPERDRIVE: inject("connectorUrl") },
				bindings: {
					// The auth schema, applied to the simulated D1 by test/setup.ts, so
					// tests sign in through the real Better Auth tables.
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
					// A fixed, test-only secret, so tests don't depend on a local
					// .dev.vars (CI has none). It signs nothing outside tests.
					BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000",
					// The branch owner, only for the migration runner tests.
					TEST_OWNER_DATABASE_URL: inject("ownerDatabaseUrl"),
				},
			},
		})),
	],
	test: {
		globalSetup: ["./test/global-setup.ts"],
		setupFiles: ["./test/setup.ts"],
	},
});
