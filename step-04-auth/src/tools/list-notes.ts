import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type NotesStore, noteSummarySchema } from "../notes.ts";
import { toolError, withStoreErrors } from "./errors.ts";

const inputSchema = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("How many notes to return, from 1 to 50. Defaults to 20."),
	cursor: z
		.string()
		.min(1)
		.max(1_000)
		.optional()
		.describe("The nextCursor from a previous list_notes call, to get the next page. Leave it out for the first page."),
});

const outputSchema = z.object({
	notes: z.array(noteSummarySchema).describe("Note summaries: ID, title, category and creation time, without the body."),
	nextCursor: z.string().optional().describe("Pass this back as cursor to get more notes. Missing when there are no more."),
});

export function registerListNotes(server: McpServer, store: NotesStore): void {
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List the saved notes, a page at a time, showing each note's ID, title, category and creation time but not its text. Use this when the user asks what notes exist, or when you need a note's ID and don't have it. To read a note's full text, call get_note with its ID.",
			inputSchema,
			outputSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ limit, cursor }) =>
			withStoreErrors("list_notes", "Nothing was changed. Try again in a moment.", async () => {
				let output: Awaited<ReturnType<NotesStore["list"]>>;
				try {
					output = await store.list(limit, cursor);
				} catch (error) {
					// KV rejects a cursor that is made up, mistyped or too old. Without a
					// cursor, let withStoreErrors report it as a store failure.
					if (!cursor) throw error;
					console.error("list_notes failed with a cursor", error);
					return toolError(
						"That cursor is not valid or has expired. Call list_notes without a cursor to start from the first page.",
					);
				}

				const lines = output.notes.map((n) => `- ${n.title} [${n.category}] (${n.id})`);
				const more = output.nextCursor ? "\nMore notes exist: call list_notes again with the cursor." : "";
				const text =
					output.notes.length === 0
						? cursor
							? "No more notes. Every note has been listed."
							: "No notes found."
						: `${output.notes.length} note(s):\n${lines.join("\n")}${more}`;

				return { content: [{ type: "text", text }], structuredContent: output };
			}),
	);
}
