import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public origin when deployed.
const DEPLOYED_URL = "https://learn-mcp-step-04.imran350.workers.dev";
// The local dev server (`npm run dev`, Vite's default port).
const LOCAL_URL = "http://localhost:5173";

// The config is a function of the mode: Vite runs `npm run dev` in
// "development", Vitest uses "test", and a deploy builds in "production".
export default defineConfig(({ mode }) => ({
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
			// The Worker's public origin: Better Auth's issuer, and the base of the
			// /mcp resource URL that tokens are audience-bound to. Not a secret.
			// Local runs use localhost, so local tokens are made for the local /mcp.
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and the signed OAuth query. Set with
			// `npx cf workers secrets update BETTER_AUTH_SECRET` in your own
			// terminal; locally it comes from the git-ignored .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
