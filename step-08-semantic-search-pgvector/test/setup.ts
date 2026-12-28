import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Creates Better Auth's tables in the simulated D1 before the tests run.
// applyD1Migrations records what it applied, so running it per file is safe.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
