import type { SqlClient } from "../db/migrate.ts";
import type { InDatabase } from "../db/tenant-route.ts";
import { type DatabaseBinding, DEDICATED_BINDINGS, SHARED_BINDING } from "../src/tenant/route.ts";
import { connect, ensureDatabase, migratableBranch, type NeonProject, neonFromEnv, withDatabase } from "./db-node.ts";
import { MAIN_DATABASE } from "./neon.ts";

/**
 * EVERY TENANT DATABASE, and where it lives. The operator scripts read this
 * list, so none can forget a database or pick the wrong one.
 *
 * It is keyed by the Worker's bindings: a new dedicated binding in
 * src/tenant/route.ts fails the typecheck until it has a place here, and so
 * can't miss a migration.
 */

/** The second database that tests and local development use as the enterprise company's. */
export const LOCAL_ENTERPRISE_DATABASE = "stockroom_enterprise";

interface Place {
	project: NeonProject;
	database: string;
	/** What to call it in a script's output. */
	name: string;
}

const PLACES: Record<string, Record<DatabaseBinding, Place>> = {
	// The live server: two Neon projects, each with a branch of this name.
	"step-10": {
		HYPERDRIVE: { project: "shared", database: MAIN_DATABASE, name: "shared (project learn-mcp)" },
		HYPERDRIVE_ENTERPRISE: { project: "enterprise", database: MAIN_DATABASE, name: "enterprise (project learn-mcp-enterprise)" },
	},
	// `npm run dev`: two databases on one branch, to save branches.
	"step-10-dev": {
		HYPERDRIVE: { project: "shared", database: MAIN_DATABASE, name: "shared (local)" },
		HYPERDRIVE_ENTERPRISE: { project: "shared", database: LOCAL_ENTERPRISE_DATABASE, name: "enterprise (local)" },
	},
};

/** The shared database first: it holds the tenants table that points at the others. */
export const ALL_BINDINGS: readonly DatabaseBinding[] = [SHARED_BINDING, ...DEDICATED_BINDINGS];

/** What to call one of a branch's databases in a script's output. */
export const databaseName = (branch: string | undefined, binding: DatabaseBinding): string => PLACES[branch ?? ""]?.[binding].name ?? binding;

export interface TenantDatabase {
	binding: DatabaseBinding;
	name: string;
	branch: string;
	/** The owner's direct connection string. Holds a password: never log it. */
	ownerUrl: string;
}

/** One tenant database. Refuses production and earlier steps' branches, in either project. */
export async function tenantDatabase(branchName: string | undefined, binding: DatabaseBinding, { create = false } = {}): Promise<TenantDatabase> {
	const place = branchName === undefined ? undefined : PLACES[branchName]?.[binding];
	const api = neonFromEnv(place?.project);
	// Before the check below, so a refused branch is refused for the right reason.
	const branch = await migratableBranch(api, branchName);
	if (!place) throw new Error(`"${branch.name}" has no tenant databases. Use step-10 or step-10-dev.`);
	const mainUrl = await api.ownerConnectionString(branch.id);
	const ownerUrl =
		create && place.database !== MAIN_DATABASE ? await ensureDatabase(mainUrl, place.database) : withDatabase(mainUrl, place.database);
	return { binding, name: place.name, branch: branch.name, ownerUrl };
}

/** Runs `run` in one transaction on a tenant database, as its owner. An error undoes everything it wrote. */
export async function inTransaction<T>({ ownerUrl }: TenantDatabase, run: (client: SqlClient) => Promise<T>): Promise<T> {
	const client = await connect(ownerUrl);
	try {
		await client.query("BEGIN");
		const result = await run(client);
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	} finally {
		await client.end();
	}
}

/** inTransaction(), for whichever of a branch's databases is asked for. */
export const inDatabaseOn = (branch: string | undefined): InDatabase => async (binding, run) => inTransaction(await tenantDatabase(branch, binding), run);
