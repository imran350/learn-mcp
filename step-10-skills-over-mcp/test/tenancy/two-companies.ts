import { env, withEnv } from "cloudflare:workers";
import type { Client } from "pg";
import { addMarkedCompany, asOwner } from "../companies.ts";
import { callingDirectly, type Connection, connectNewUser } from "../helpers.ts";

// Two companies for the cross-tenant suite: "small" on the shared tier, and
// "retailer" on the enterprise tier.
//
// Their real data is in two different databases, so on its own an attack would
// fail just because the rows aren't there. That would say nothing about the
// policies. So each company's data is ALSO copied, under its own ID, into the
// other one's database, as a bad migration might leave it behind. Now only the
// server's own guards stand between an attacker and those rows.

export type Tier = "shared" | "enterprise";

/**
 * Only one company in a database can hold the enterprise binding, and
 * test/tenant-routing.test.ts, which runs at the same time, has it in the main
 * test database. So this suite uses the same two databases the other way round.
 */
const DATABASE = { shared: "enterprise", enterprise: "shared" } as const;

const BINDINGS = { ...env, HYPERDRIVE: env.HYPERDRIVE_ENTERPRISE, HYPERDRIVE_ENTERPRISE: env.HYPERDRIVE };

/** Runs a whole test with the databases that way round. Don't nest it: use withBindings() inside. */
export const inSuite = <T>(run: () => Promise<T>): Promise<T> => withEnv(BINDINGS, () => callingDirectly(run)) as Promise<T>;

/** Swaps some bindings for one part of a test. */
export const withBindings = <T>(swapped: Record<string, unknown>, run: () => Promise<T>): Promise<T> =>
	withEnv({ ...env, ...swapped }, run) as Promise<T>;

/** Runs as the owner of the database that companies on this tier use. It sees every company's rows. */
export const asOwnerOf = <T>(tier: Tier, run: (client: Client) => Promise<T>): Promise<T> => asOwner(run, DATABASE[tier]);

/** The bindings, with a role that row-level security doesn't apply to. */
export const BYPASSING = {
	HYPERDRIVE: { connectionString: env.TEST_ENTERPRISE_OWNER_DATABASE_URL },
	HYPERDRIVE_ENTERPRISE: { connectionString: env.TEST_OWNER_DATABASE_URL },
};

export const authDb = (sql: string, ...params: unknown[]) => env.AUTH_DB.prepare(sql).bind(...params);

/** The request ID of a company's first order, which an attacker has somehow learned. Different for each, so an attacker can't just find an order of its own. */
export const requestOf = (marker: string): string => `request-of-${marker}`;

/** The real cache, also while a test has put something else in its place. */
const CACHE = env.SETTINGS_CACHE;

export interface Company {
	tier: Tier;
	/** Its admin's connection. */
	admin: Connection;
	/** Starts every name in its real data. */
	own: string;
	/** Starts every name in the copy that was left in the other company's database. */
	copy: string;
	/** Text that is only ever about this company. */
	secrets: string[];
}

/** The two companies share no word in their markers: to a search by meaning, "small-own" and "retailer-own" would look alike. */
async function company(name: string, tier: Tier, own: string, copy: string): Promise<Company> {
	const admin = await connectNewUser();
	await authDb('UPDATE "organization" SET "name" = ? WHERE "id" = ?', `${name}-company`, admin.orgId).run();
	await authDb('UPDATE "user" SET "name" = ? WHERE "id" = ?', `${name}-admin`, admin.userId).run();
	return { tier, admin, own: `${name}-${own}`, copy: `${name}-${copy}`, secrets: [`${name}-`, admin.orgId, admin.userId, admin.email] };
}

/** One company's data in one database. `orderedBy` is who made its first order. */
async function addData(client: Client, { admin: { orgId }, secrets }: Company, marker: string, threshold: number, orderedBy: string): Promise<void> {
	await addMarkedCompany(client, orgId, marker);
	await client.query("UPDATE public.orders SET created_by = $2, request_id = $3 WHERE org_id = $1 AND order_no = $4", [orgId, orderedBy, requestOf(marker), `${marker}-1`]);
	await client.query("INSERT INTO public.company_settings (org_id, currency, monthly_sales_threshold) VALUES ($1, 'CHF', $2)", [orgId, threshold]);
	// The settings hold no names, so this number is what gives them away.
	secrets.push(String(threshold));
}

export async function twoCompanies(): Promise<Record<Tier, Company>> {
	const small = await company("small", "shared", "own", "copy");
	const retailer = await company("retailer", "enterprise", "real", "spare");
	await asOwnerOf("shared", async (client) => {
		await client.query("INSERT INTO public.tenants (org_id, tier, binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [retailer.admin.orgId]);
		await addData(client, small, small.own, 1_234_567.25, small.admin.userId);
		// As if the attacker had made this order: then their user ID doesn't hide it, only the company does.
		await addData(client, retailer, retailer.copy, 3_108_642.75, small.admin.userId);
	});
	await asOwnerOf("enterprise", async (client) => {
		await client.query("INSERT INTO public.tenants (org_id, tier) VALUES ($1, 'shared')", [small.admin.orgId]);
		await addData(client, retailer, retailer.own, 2_468_013.25, retailer.admin.userId);
		await addData(client, small, small.copy, 7_654_321.75, retailer.admin.userId);
	});
	return { shared: small, enterprise: retailer };
}

/** Which of a company's secrets a text gives away. */
export const secretsIn = (text: string, { secrets }: Company): string[] => secrets.filter((secret) => text.includes(secret));

/** Every table with an org_id, in the database for this tier. */
async function companyTables(client: Client): Promise<string[]> {
	const { rows } = await client.query(
		`SELECT format('%I.%I', n.nspname, t.relname) AS name FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
		  WHERE t.relkind IN ('r', 'p') AND n.nspname !~ '^(pg_|information_schema$)'
		    AND EXISTS (SELECT FROM pg_attribute WHERE attrelid = t.oid AND attname = 'org_id' AND NOT attisdropped) ORDER BY 1`,
	);
	return rows.map((r) => String(r.name));
}

/**
 * Everything a company has, in both databases, the sign-in data and the cache,
 * shortened to counts and hashes. The same before and after means that nothing
 * was added, changed or removed.
 */
export async function fingerprint({ admin: { orgId, userId } }: Company): Promise<Record<string, unknown>> {
	const inDatabase = (tier: Tier) =>
		asOwnerOf(tier, async (client) => {
			const parts = (await companyTables(client)).map(
				(table) => `SELECT '${table}' AS name, count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM ${table} t WHERE org_id = $1`,
			);
			return (await client.query(parts.join(" UNION ALL "), [orgId])).rows;
		});
	const signIn: Record<string, unknown> = {};
	for (const [table, column, id] of [
		["organization", "id", orgId],
		["user", "id", userId],
		["member", "organizationId", orgId],
		["invitation", "organizationId", orgId],
		["oauthConsent", "referenceId", orgId],
		["oauthRefreshToken", "referenceId", orgId],
	] as const) {
		signIn[table] = (await authDb(`SELECT * FROM "${table}" WHERE "${column}" = ? ORDER BY "id"`, id).all()).results;
	}
	const { keys } = await CACHE.list({ prefix: `org:${orgId}:` });
	const cached = await Promise.all(keys.map(async ({ name }) => [name, await CACHE.get(name)]));
	const [shared, enterprise] = await Promise.all([inDatabase("shared"), inDatabase("enterprise")]);
	return { shared, enterprise, signIn, cached };
}
