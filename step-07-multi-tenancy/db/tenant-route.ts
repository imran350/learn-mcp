import { bindingFor, type DatabaseBinding, parseRoute, ROUTE_SQL, type TenantRoute } from "../src/tenant/route.ts";
import { DEMO_ORG, setCompany } from "./company.ts";
import type { SqlClient } from "./migrate.ts";
import { countRows } from "./seed.ts";

/** A company's route, for the operator scripts. Call it inside a transaction on the shared database. */
export async function companyRoute(shared: SqlClient, orgId: string): Promise<TenantRoute> {
	await setCompany(shared, orgId);
	const route = parseRoute((await shared.query(ROUTE_SQL, [orgId])).rows);
	if (!route) throw new Error(`The tenants row of ${orgId} has a tier or binding this code doesn't know. Correct it by hand first.`);
	return route;
}

/** Opens one tenant database, runs `run` in a transaction on it, and closes it. */
export type InDatabase = <T>(binding: DatabaseBinding, run: (client: SqlClient) => Promise<T>) => Promise<T>;

/**
 * Changes a company's tier. This is the only code that writes the tenants table.
 *
 * It refuses when the company has rows in the database it would leave or the
 * one it would join. Changing the tier moves no data: rows left behind would
 * vanish from the company's view, and old rows ahead would appear in it. Reading
 * the new database also proves it is there and migrated before anyone is sent to it.
 */
export async function changeRoute(inDatabase: InDatabase, orgId: string, route: TenantRoute): Promise<{ from: TenantRoute; changed: boolean }> {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) throw new Error("That isn't a company ID. Use the companyId that who_am_i returns.");
	if (orgId === DEMO_ORG) throw new Error("The demo company is sample data in every database, so it has no tier.");
	const to = bindingFor(route);

	return inDatabase("HYPERDRIVE", async (shared) => {
		const from = await companyRoute(shared, orgId);
		if (bindingFor(from) === to) return { from, changed: false };

		for (const binding of [bindingFor(from), to]) {
			const hasRows = await inDatabase(binding, async (client) => {
				const counts = Object.values(await countRows(client, orgId));
				// Asked here, not in countRows(): saved settings mustn't stop db:seed.
				const settings = await client.query("SELECT 1 FROM public.company_settings WHERE org_id = $1", [orgId]);
				return counts.some((n) => n > 0) || settings.rows.length > 0;
			});
			if (hasRows) {
				throw new Error(`${orgId} already has rows (sales data or settings) in the ${binding} database. Changing a tier doesn't move data, so nothing was changed.`);
			}
		}

		await shared.query(
			`INSERT INTO public.tenants (org_id, tier, binding) VALUES ($1, $2, $3)
			 ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, binding = excluded.binding, updated_at = now()`,
			[orgId, route.tier, route.binding],
		);
		return { from, changed: true };
	});
}
