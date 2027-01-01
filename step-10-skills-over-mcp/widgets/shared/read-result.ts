import type { z } from "zod";

/** What a widget has to show right now. */
export type View<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "failed" } | { state: "cancelled" };

/** The parts of a tool's result that a page reads. */
interface Result {
	isError?: boolean;
	structuredContent?: unknown;
}

/**
 * Turns a tool's result into something to show. The schema is the tool's own
 * output schema. The check matters because a page can outlive a deploy: an old
 * chat may hand a new page a result with an older shape.
 */
export function readResult<T>(schema: z.ZodType<T>, result: Result): View<T> {
	if (result.isError) return { state: "failed" };
	const read = schema.safeParse(result.structuredContent);
	if (read.success) return { state: "ready", data: read.data };
	// Only where the shape is wrong, never the values: they are a company's data.
	console.error("The result has an unexpected shape at:", read.error.issues.map((issue) => issue.path.join(".") || "(top)").join(", "));
	return { state: "failed" };
}
