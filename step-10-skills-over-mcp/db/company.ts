import type { SqlClient } from "./migrate.ts";

/** The company that owns the sample data the migrations create. */
export const DEMO_ORG = "demo";

/**
 * Sets the company for the rest of the current transaction, exactly as
 * forTenant() does for a tool (src/db/client.ts). The row-level security
 * policies then show and accept only this company's rows. Call it after BEGIN:
 * outside a transaction it lasts for that one statement, so nothing is visible.
 */
export async function setCompany(client: SqlClient, orgId: string): Promise<void> {
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}
