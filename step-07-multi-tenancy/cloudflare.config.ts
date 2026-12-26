import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public origin when deployed.
const DEPLOYED_URL = "https://learn-mcp-step-07.imran350.workers.dev";
// The local dev server (`npm run dev`, Vite's default port).
const LOCAL_URL = "http://localhost:5173";

// The config is a function of the mode: Vite runs `npm run dev` in
// "development", Vitest uses "test", and a deploy builds in "production".
export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-07",
		// The day this step was created, in UTC (a local date ahead of UTC is
		// rejected). Node.js compatibility is on by default from 2026-08-04, so
		// no nodejs_compat flag is needed. This step was created on 2026-12-24,
		// but the pinned Workers runtime supports dates only up to 2026-12-22.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// Better Auth's database: users, sessions, OAuth clients and tokens,
			// companies and members. Auth data only; business data lives in Neon.
			// `npx cf d1 create --name learn-mcp-step-07-auth`, step 07's own sign-in
			// database, so step 06's users and tokens are untouched. An ID isn't a secret.
			// Migrations live in ./migrations and are applied by ID with
			// `npx cf d1 migrations apply <id> --local` first, then without --local
			// (cf writes to the remote database by default).
			AUTH_DB: bindings.d1({ id: "45167618-bf1f-4144-a766-d59212fbf7a9" }),
			// The Worker's public origin: Better Auth's issuer, and the base of the
			// /mcp resource URL that tokens are audience-bound to. Not a secret.
			// Local runs use localhost, so local tokens are made for the local /mcp.
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and the signed OAuth query. Set with
			// `npx cf workers secrets update BETTER_AUTH_SECRET` in your own
			// terminal; locally it comes from the git-ignored .dev.vars.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The business database: Neon Postgres, through Hyperdrive, which pools
			// connections and holds the password of stockroom_connector (never the
			// owner), so the Worker has no database secret. Query caching is off. Made
			// with `npm run hyperdrive:create -- --database shared`; an ID isn't a secret.
			// `npm run dev` skips Hyperdrive and connects straight to step-07-dev, with
			// the strings `npm run db:connector-password` writes to .env, one for each
			// binding. Tests get theirs for a Neon branch made for the test run.
			//
			// This is the shared database: most companies' data, and the tenants
			// table that says which company has a database of its own.
			HYPERDRIVE: bindings.hyperdrive({ id: "263bbfd709114513bbd53cd9ddb342b3" }),
			// The enterprise company's own database, in its own Neon project. Made with
			// `npm run hyperdrive:create -- --database enterprise`, caching off too.
			// Only the router (src/db/client.ts) reads this name, from the tenants table.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "c0572a08068f4138b77a64155d0b1455" }),
			// A short-lived copy of each company's settings, under org:<orgId>:settings
			// (src/settings.ts). Neon has the real ones, so losing this loses nothing.
			// Made with `npx cf kv namespaces create --title learn-mcp-step-07-settings`.
			SETTINGS_CACHE: bindings.kv({ id: "a84e3e17e97745a6a75ef39a0c8caccc" }),
		},
	},
}));
