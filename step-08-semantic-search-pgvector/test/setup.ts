import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { aroundEach } from "vitest";
import { onItsOwn } from "./on-its-own.ts";

// Creates Better Auth's tables in the simulated D1 before the tests run.
// applyD1Migrations records what it applied, so running it per file is safe.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);

// No test sees what an earlier one left behind. The time is for the calls of a
// test that has just stopped to end, on a slow connection.
aroundEach(onItsOwn, 60_000);
