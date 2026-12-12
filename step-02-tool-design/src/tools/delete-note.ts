import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type NotesStore, noteIdSchema } from "../notes.ts";

const inputSchema = z.object({ id: noteIdSchema });

const outputSchema = z.object({
	id: z.string().describe("The ID of the note that was deleted."),
	title: z.string().describe("The title of the note that was deleted."),
});

export function registerDeleteNote(server: McpServer, store: NotesStore): void {
	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Permanently delete one note by its ID. It cannot be undone. Use this only when the user asks to delete or remove a specific note. If you only know the note's title, call list_notes first to find its ID.",
			inputSchema,
			outputSchema,
			// Destructive, so clients ask the user first. Idempotent, because
			// deleting the same note twice leaves the same end state.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			// Read first so the reply can name what was deleted, and so a wrong ID
			// gets a useful error instead of a silent "ok".
			const note = await store.get(id);

			if (!note) {
				return {
					isError: true,
					content: [{ type: "text", text: `No note has the ID ${id}, so nothing was deleted. Call list_notes to see the notes that exist.` }],
				};
			}

			await store.delete(id);
			const output = { id: note.id, title: note.title };

			return {
				content: [{ type: "text", text: `Deleted note "${note.title}" (${note.id}).` }],
				structuredContent: output,
			};
		},
	);
}
