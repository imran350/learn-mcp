/**
 * Is there really a company with this ID? Companies live in the sign-in
 * database (D1), and Neon has no copy of them, so Neon accepts data for any ID
 * at all, even a placeholder pasted by mistake. The operator scripts therefore
 * ask here first, before they open Neon.
 */

/** Runs one statement on the sign-in database and gives the rows as arrays, as D1 does. */
export type AuthQuery = (sql: string, params: string[]) => Promise<unknown[][]>;

/** Undefined means there is no such company. If it can't tell, it must throw. */
export type FindCompany = (orgId: string) => Promise<{ name: string } | undefined>;

export function findCompanyWith(query: AuthQuery): FindCompany {
	return async (orgId) => {
		const [row] = await query('SELECT "id", "name" FROM "organization" WHERE "id" = ?', [orgId]);
		return row && row[0] === orgId ? { name: String(row[1]) } : undefined;
	};
}

/** The company, or an error that stops the script. */
export async function requireCompany(find: FindCompany, orgId: string): Promise<{ name: string }> {
	const company = await find(orgId);
	if (!company) throw new Error(`No company has the ID "${orgId}" in the sign-in database. Copy the companyId exactly from who_am_i.`);
	return company;
}
