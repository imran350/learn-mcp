import { parseArgs } from "node:util";
import { safeDbError } from "../db/safe-error.ts";
import { changeRoute } from "../db/tenant-route.ts";
import { parseRoute } from "../src/tenant/route.ts";
import { companiesOn } from "./auth-db.ts";
import { inDatabaseOn } from "./tenant-databases.ts";

/**
 * npm run tenant:set-tier -- --branch step-07 --org <companyId> --tier enterprise --binding HYPERDRIVE_ENTERPRISE
 * npm run tenant:set-tier -- --branch step-07 --org <companyId> --tier shared
 *
 * The only way to change a company's tier: no tool can. Run it BEFORE
 * `npm run db:seed`, because it refuses a company that already has data.
 * The change takes effect on the company's next call.
 *
 * It looks the company up in the sign-in database (D1) first, and refuses an ID
 * that no company has. Copy the ID from who_am_i.
 */

const { values } = parseArgs({
	options: { branch: { type: "string" }, org: { type: "string" }, tier: { type: "string" }, binding: { type: "string" } },
});
if (!values.org || !values.tier) {
	throw new Error("Say which company and tier, for example: -- --branch step-07 --org <companyId> --tier enterprise --binding HYPERDRIVE_ENTERPRISE");
}
const route = parseRoute([{ tier: values.tier, binding: values.binding ?? null }]);
if (!route) throw new Error("Use --tier shared on its own, or --tier enterprise with --binding HYPERDRIVE_ENTERPRISE.");

try {
	const { name, from, changed } = await changeRoute(inDatabaseOn(values.branch), companiesOn(values.branch), values.org, route);
	console.log(
		changed
			? `${name} (${values.org}) on "${values.branch}": ${from.tier} -> ${route.tier}. Load its data next, with db:seed.`
			: `${name} (${values.org}) on "${values.branch}" is already on the ${route.tier} tier. Nothing was changed.`,
	);
} catch (error) {
	console.error(`Nothing was changed: ${safeDbError(error)}`);
	process.exitCode = 1;
}
