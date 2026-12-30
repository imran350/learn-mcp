import { types } from "pg";
import type { CustomTypesConfig } from "pg";

/**
 * How pg turns Postgres values into JavaScript, per connection.
 *
 * One change from pg's default: a `date` (a calendar day, no time or zone)
 * stays the plain string Postgres sent, such as "2026-01-02". By default pg
 * makes it a JavaScript Date at local midnight, and in Pakistan (UTC+5) that
 * prints as "2026-01-01T19:00:00.000Z": the day before. A tool would then
 * report sales on the wrong day.
 *
 * Passed as `types` to every pg Client (the Worker's and the scripts'), so it
 * never changes pg's global settings.
 */
export const pgTypes: CustomTypesConfig = {
	getTypeParser: ((oid: number, format?: "text" | "binary") =>
		oid === types.builtins.DATE ? (value: string) => value : types.getTypeParser(oid, format)) as CustomTypesConfig["getTypeParser"],
};
