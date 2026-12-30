// Bindings that exist only in tests (see vitest.config.ts).
declare namespace Cloudflare {
	interface Env {
		TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
		TEST_OWNER_DATABASE_URL: string;
		TEST_ENTERPRISE_OWNER_DATABASE_URL: string;
	}
}
