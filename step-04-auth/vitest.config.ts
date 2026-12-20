import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs tests inside the Workers runtime, reading cloudflare.config.ts.
export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				bindings: {
					// The auth schema, applied to the simulated D1 by test/setup.ts, so
					// tests sign in through the real Better Auth tables.
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
					// A fixed, test-only secret, so tests don't depend on a local
					// .dev.vars (CI has none). It signs nothing outside tests.
					BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000",
				},
			},
		})),
	],
	test: {
		setupFiles: ["./test/setup.ts"],
	},
});
