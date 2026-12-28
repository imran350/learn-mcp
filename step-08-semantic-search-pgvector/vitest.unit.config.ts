import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Leads nowhere: a unit test that opens a database fails at once.
const NO_DATABASE = "postgres://nobody:nothing@127.0.0.1:1/none";

// `npm run test:unit`: only the tests that need no network, no Neon branch and no
// Cloudflare sign-in, so they run anywhere, CI included, in a few seconds.
export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			remoteBindings: false,
			miniflare: {
				hyperdrives: { HYPERDRIVE: NO_DATABASE, HYPERDRIVE_ENTERPRISE: NO_DATABASE },
				// The same test-only value as in vitest.config.ts.
				bindings: { BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000" },
			},
		}),
	],
	test: { include: ["test/unit/**/*.test.ts"] },
});
