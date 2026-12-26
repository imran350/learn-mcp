import { betterAuth } from "better-auth";
import { DatabaseSync } from "node:sqlite";
import { buildAuthOptions } from "./src/auth/options.ts";

/**
 * Used ONLY by Better Auth's CLI, to write the D1 schema:
 *
 *   npx auth generate --config auth.cli.ts --output migrations/0001_better_auth.sql
 *
 * The CLI runs in Node, where `cloudflare:workers` and the D1 binding don't
 * exist, so this file builds the same options as the Worker with placeholder
 * values and an empty in-memory SQLite database from Node's built-in
 * node:sqlite. D1 is SQLite too, so the CLI compares the plugins' tables with
 * that empty database and writes the CREATE statements D1 needs. The schema
 * depends only on the plugin list, which comes from the shared
 * buildAuthOptions(). This file is never deployed.
 */
export const auth = betterAuth(
	buildAuthOptions({
		baseURL: "http://localhost:5173",
		secret: "cli-only-placeholder-not-a-real-secret-0000",
		database: new DatabaseSync(":memory:"),
		companies: {
			onUserCreated: async () => {},
			needsCompanyChoice: async () => false,
			companyForConsent: async () => {
				throw new Error("The CLI never signs anyone in.");
			},
			isMember: async () => false,
			invitationProblem: async () => undefined,
		},
	}),
);
