import { safeDbError } from "./safe-error.ts";

/** One tenant database the runner must bring up to date. */
export interface MigrationTarget {
	name: string;
	/** Applies what is missing and returns the names of the files it applied. */
	migrate(): Promise<string[]>;
}

export interface MigrateAllResult {
	/** Up to date now, with the files this run applied to each. */
	done: { name: string; applied: string[] }[];
	failed?: { name: string; reason: string };
	/** Never opened, because an earlier database failed. */
	notStarted: string[];
}

/**
 * Migrates every tenant database, one after another, and STOPS at the first
 * failure. Carrying on would spread a broken migration to more customers.
 *
 * The databases before the failure keep what they got, so for a while they are
 * ahead of the rest. That is safe to leave: fix the file and run it again, and
 * each database applies only what it is missing.
 */
export async function migrateAll(targets: readonly MigrationTarget[]): Promise<MigrateAllResult> {
	const done: MigrateAllResult["done"] = [];
	for (const [i, target] of targets.entries()) {
		try {
			done.push({ name: target.name, applied: await target.migrate() });
		} catch (error) {
			return { done, failed: { name: target.name, reason: safeDbError(error) }, notStarted: targets.slice(i + 1).map((t) => t.name) };
		}
	}
	return { done, notStarted: [] };
}
