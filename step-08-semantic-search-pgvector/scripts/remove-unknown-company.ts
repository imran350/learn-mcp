import { parseArgs } from "node:util";
import { findLeftovers, removeLeftovers, totalRows } from "../db/remove-unknown.ts";
import { safeDbError } from "../db/safe-error.ts";
import { companiesOn } from "./auth-db.ts";
import { databaseName, inDatabaseOn } from "./tenant-databases.ts";

/**
 * npm run tenant:remove-unknown -- --branch step-08 --org <id>
 * npm run tenant:remove-unknown -- --branch step-08 --org <id> --delete <rows>
 *
 * For data that was saved under an ID no company has. The first form only shows
 * what is there. The second deletes it, and only if the number of rows is still
 * the one you were shown. It refuses a real company, and it can't be undone.
 */

const { values } = parseArgs({ options: { branch: { type: "string" }, org: { type: "string" }, delete: { type: "string" } } });
const { branch, org } = values;
if (!org) throw new Error("Say which ID, for example: -- --branch step-08 --org <id>");
if (values.delete !== undefined && !/^[1-9]\d*$/.test(values.delete)) throw new Error("After --delete, give the number of rows the preview showed.");

try {
	const find = companiesOn(branch);
	const inDatabase = inDatabaseOn(branch);
	const leftovers = values.delete === undefined ? await findLeftovers(inDatabase, find, org) : await removeLeftovers(inDatabase, find, org, Number(values.delete));
	const total = totalRows(leftovers);

	if (total === 0) console.log(`Nothing is saved under "${org}", so there is nothing to delete.`);
	else {
		console.log(values.delete === undefined ? `PREVIEW, nothing was changed. No company has the ID "${org}", but these rows do:` : `Deleted ${total} rows of "${org}":`);
		console.table(leftovers.map((l) => ({ database: databaseName(branch, l.binding), table: l.table, rows: l.rows })));
		if (values.delete === undefined) console.log(`To delete exactly these ${total} rows, run this again with --delete ${total}`);
	}
} catch (error) {
	console.error(`Stopped: ${safeDbError(error)}`);
	process.exitCode = 1;
}
