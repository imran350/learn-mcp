import { bindingFor, type DatabaseBinding, parseRoute, ROUTE_SQL, SHARED_BINDING, type TenantRoute } from "../src/tenant/route.ts";
import { DEMO_ORG, setCompany } from "./company.ts";
import type { SqlClient } from "./migrate.ts";
import { type FindCompany, requireCompany } from "./real-company.ts";
import { addSamplePlaybook, type SamplePlaybook } from "./sample-playbooks.ts";
import { countRows, seedCompany } from "./seed.ts";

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
 *
 * It also refuses an ID that no company has. That row would do nothing except
 * hold on to the binding, which only one company can have.
 */
export async function changeRoute(
	inDatabase: InDatabase,
	find: FindCompany,
	orgId: string,
	route: TenantRoute,
): Promise<{ name: string; from: TenantRoute; changed: boolean }> {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) throw new Error("That isn't a company ID. Use the companyId that who_am_i returns.");
	if (orgId === DEMO_ORG) throw new Error("The demo company is sample data in every database, so it has no tier.");
	// Before anything in Neon is opened.
	const { name } = await requireCompany(find, orgId);
	const to = bindingFor(route);

	return inDatabase(SHARED_BINDING, async (shared) => {
		const from = await companyRoute(shared, orgId);
		if (bindingFor(from) === to) return { name, from, changed: false };

		for (const binding of [bindingFor(from), to]) {
			const hasRows = await inDatabase(binding, async (client) => {
				const counts = Object.values(await countRows(client, orgId));
				// Asked here, not in countRows(): saved settings, playbooks and policies mustn't stop db:seed.
				const others = await client.query(
					`SELECT 1 FROM public.company_settings WHERE org_id = $1
					 UNION ALL SELECT 1 FROM public.company_playbook WHERE org_id = $1
					 UNION ALL SELECT 1 FROM public.policy_documents WHERE org_id = $1`,
					[orgId],
				);
				return counts.some((n) => n > 0) || others.rows.length > 0;
			});
			if (hasRows) {
				throw new Error(`${orgId} already has rows (sales data, policies, a playbook or settings) in the ${binding} database. Changing a tier doesn't move data, so nothing was changed.`);
			}
		}

		await shared.query(
			`INSERT INTO public.tenants (org_id, tier, binding) VALUES ($1, $2, $3)
			 ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, binding = excluded.binding, updated_at = now()`,
			[orgId, route.tier, route.binding],
		);
		return { name, from, changed: true };
	});
}

/**
 * Copies the demo data into a company, in the database its route leads to, and
 * gives it one of the sample playbooks if it has none of its own. Refuses an ID that no company has, before anything in Neon is opened.
 */
export async function loadSampleData(
	inDatabase: InDatabase,
	find: FindCompany,
	orgId: string,
	playbook: SamplePlaybook,
): Promise<{ name: string; binding: DatabaseBinding; seeded: boolean; counts: Record<string, number>; playbookAdded: boolean }> {
	const { name } = await requireCompany(find, orgId);
	const binding = bindingFor(await inDatabase(SHARED_BINDING, (shared) => companyRoute(shared, orgId)));
	return inDatabase(binding, async (client) => ({
		name,
		binding,
		seeded: await seedCompany(client, orgId),
		// This also leaves the transaction set to the company, which the next line needs.
		counts: await countRows(client, orgId),
		playbookAdded: await addSamplePlaybook(client, orgId, playbook),
	}));
}
