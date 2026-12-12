import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	BODY_MAX,
	categorySchema,
	newNoteId,
	type Note,
	type NotesChanged,
	type NotesStore,
	noteSchema,
	TITLE_MAX,
} from "../notes.ts";
import { withStoreErrors } from "./errors.ts";

const inputSchema = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(TITLE_MAX)
		.describe(`A short title, up to ${TITLE_MAX} characters, for example "Call back Al-Noor Traders".`),
	body: z
		.string()
		.trim()
		.min(1)
		.max(BODY_MAX)
		.describe(`The text of the note, up to ${BODY_MAX} characters.`),
	category: categorySchema.default("general"),
});

export function registerCreateNote(server: McpServer, store: NotesStore, notesChanged: NotesChanged): void {
	server.registerTool(
		"create_note",
		{
			title: "Create a note",
			description:
				"Save a new note with a title, text and category, and return its ID. Use this when the user asks you to note, remember, write down or save something. Each call creates a separate note, so call it once per note. It cannot edit an existing note.",
			inputSchema,
			outputSchema: noteSchema,
			// Not idempotent: calling it twice saves two notes.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ title, body, category }) =>
			withStoreErrors(
				"create_note",
				"The note was probably not saved. Call list_notes to check before trying again, so it isn't saved twice.",
				async () => {
					const note: Note = { id: newNoteId(), title, body, category, createdAt: new Date().toISOString() };
					await store.create(note);
					// Only after the write succeeded: a failed save changes no list.
					notesChanged();

					return {
						content: [{ type: "text", text: `Saved note "${note.title}" with ID ${note.id}.` }],
						structuredContent: note,
					};
				},
			),
	);
}
