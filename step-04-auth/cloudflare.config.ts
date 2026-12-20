import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04, so
		// no nodejs_compat flag is needed.
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			// The notes live in Workers KV, readable from every copy of the Worker.
			// The learn-mcp-step-04-notes namespace
			// (`npx cf kv namespaces create --title learn-mcp-step-04-notes`), so
			// step 04 never touches step 03's notes. An ID isn't a secret. Local dev
			// and tests use a simulated namespace.
			NOTES: bindings.kv({ id: "5bb46d6237cc4292af98dbc8816bba1a" }),
			// Better Auth's database: users, sessions, OAuth clients and tokens,
			// companies and members. Auth data only; notes stay in KV.
			// `npx cf d1 create --name learn-mcp-step-04-auth`. An ID isn't a secret.
			// Migrations live in ./migrations and are applied by ID with
			// `npx cf d1 migrations apply <id> --local` first, then without --local
			// (cf writes to the remote database by default).
			AUTH_DB: bindings.d1({ id: "5c093bb6-4c1a-4b6d-b9d6-21321368fd0c" }),
		},
	},
});
