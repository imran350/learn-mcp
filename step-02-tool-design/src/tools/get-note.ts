import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DamagedNoteError, type Note, type NotesStore, noteIdSchema, noteSchema } from "../notes.ts";
import { toolError, withStoreErrors } from "./errors.ts";

const inputSchema = z.object({ id: noteIdSchema });

export function registerGetNote(server: McpServer, store: NotesStore): void {
	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read one note in full (title, category, text and creation time) by its ID. Use this when the user wants to see what a note says. If you only know the note's title, call list_notes first to find its ID.",
			inputSchema,
			outputSchema: noteSchema,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ id }) =>
			withStoreErrors("get_note", "Nothing was changed. Try again in a moment.", async () => {
				let note: Note | null;
				try {
					note = await store.get(id);
				} catch (error) {
					if (error instanceof DamagedNoteError) {
						return toolError(
							`Note ${id} exists but is damaged and can't be read. Tell the user; they can remove it with delete_note.`,
						);
					}
					throw error;
				}

				if (!note) {
					return toolError(`No note has the ID ${id}. Call list_notes to see the notes that exist.`);
				}

				return {
					content: [{ type: "text", text: `${note.title} [${note.category}]\n\n${note.body}` }],
					structuredContent: note,
				};
			}),
	);
}
