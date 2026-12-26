import { z } from "zod";

/** The parts several tools have in common, so they behave the same way. */

/** Lower case, as Better Auth stores addresses, so the same person always matches. */
export const emailInput = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const fromInput = z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first order.");
export const toInput = z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave out to run to the latest order.");

/** What to tell the model when the period is back to front, or undefined if it's fine. */
export function periodProblem(from?: string, to?: string): string | undefined {
	return from && to && from > to ? `from (${from}) is after to (${to}). Swap them and call again.` : undefined;
}

/** Rows as a compact text table: far fewer tokens than JSON for the model to read. */
export function asTable(rows: Record<string, unknown>[]): string {
	const columns = Object.keys(rows[0] ?? {});
	return [columns, ...rows.map((row) => columns.map((c) => String(row[c] ?? "none")))].map((cells) => cells.join(" | ")).join("\n");
}
