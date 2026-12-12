import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DamagedNoteError, type NotesChanged, type NotesStore, noteIdSchema } from "../notes.ts";
import { toolError, withStoreErrors } from "./errors.ts";

const inputSchema = z.object({ id: noteIdSchema });

const outputSchema = z.object({
	id: z.string().describe("The ID of the note that was deleted."),
	title: z.string().describe("The title of the note that was deleted, or \"(damaged note)\" if it couldn't be read."),
});

export function registerDeleteNote(server: McpServer, store: NotesStore, notesChanged: NotesChanged): void {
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
		async ({ id }) =>
			withStoreErrors(
				"delete_note",
				"The note may or may not have been deleted. Call get_note with the same ID to check before trying again.",
				async () => {
					// Read first so the reply can name what was deleted, and so a wrong ID
					// gets a useful error instead of a silent "ok".
					let title: string;
					try {
						const note = await store.get(id);
						if (!note) {
							return toolError(
								`No note has the ID ${id}, so nothing was deleted. Call list_notes to see the notes that exist.`,
							);
						}
						title = note.title;
					} catch (error) {
						// A damaged note can't be read, but the user can still remove it.
						if (!(error instanceof DamagedNoteError)) throw error;
						title = "(damaged note)";
					}

					await store.delete(id);
					// Only after the delete succeeded, and never for an unknown ID,
					// which returned above without changing the list.
					notesChanged();
					const output = { id, title };

					return {
						content: [{ type: "text", text: `Deleted note "${title}" (${id}).` }],
						structuredContent: output,
					};
				},
			),
	);
}
