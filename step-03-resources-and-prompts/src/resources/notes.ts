import {
	type McpServer,
	ProtocolError,
	ProtocolErrorCode,
	type ReadResourceResult,
	ResourceNotFoundError,
	ResourceTemplate,
} from "@modelcontextprotocol/server";
import { DamagedNoteError, type Note, type NotesStore, noteIdSchema } from "../notes.ts";

// Resources are chosen by the host app or the user (a picker, an attach menu),
// not by the model. So every note is published at a stable address the user can
// attach on purpose, while the notes tools stay for the model.

export const NOTE_URI_TEMPLATE = "note://{id}";
export const noteUri = (id: string): string => `note://${id}`;

// The SDK's resources/list handler passes no cursor to the list callback and
// returns no nextCursor, so the list is one page. Cap it so a big notebook
// can't flood a client's picker. The template still reads any note by ID, and
// list_notes pages through all of them.
const LIST_LIMIT = 100;

/** The text a host attaches to the conversation when the user picks a note. */
function noteAsMarkdown(note: Note): string {
	return [`# ${note.title}`, "", `Category: ${note.category}`, `Created: ${note.createdAt}`, "", note.body].join("\n");
}

export function registerNoteResources(server: McpServer, store: NotesStore): void {
	server.registerResource(
		"note",
		new ResourceTemplate(NOTE_URI_TEMPLATE, {
			list: async () => {
				// Reads only KV metadata (title, category, date), never note bodies.
				const { notes } = await store.list(LIST_LIMIT);
				return {
					resources: notes.map((n) => ({
						uri: noteUri(n.id),
						name: n.id,
						title: n.title,
						description: `A ${n.category} note.`,
						annotations: { lastModified: n.createdAt },
					})),
				};
			},
		}),
		{
			title: "Note",
			description:
				"One saved note: its title, category, creation date and full text. Attach a note to give the conversation its contents.",
			mimeType: "text/markdown",
			// Notes change whenever one is created or deleted, and from step 4 they
			// depend on who is asking, so no cache may keep or share them.
			cacheHint: { ttlMs: 0, cacheScope: "private" },
		},
		async (uri, variables): Promise<ReadResourceResult> => {
			// The spec says servers MUST validate resource URIs. A URI is just text
			// from the client, so check the ID before it reaches KV.
			const parsed = noteIdSchema.safeParse(variables.id);
			if (!parsed.success) {
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					`${uri.href} is not a note address. Note URIs look like note://note_ followed by 32 hex characters.`,
					{ uri: uri.href },
				);
			}

			let note: Note | null;
			try {
				note = await store.get(parsed.data);
			} catch (error) {
				if (error instanceof DamagedNoteError) {
					throw new ProtocolError(
						ProtocolErrorCode.InternalError,
						`${uri.href} is stored in a shape that can't be read. It can still be removed with delete_note.`,
						{ uri: uri.href },
					);
				}
				console.error("resources/read failed", error);
				throw new ProtocolError(ProtocolErrorCode.InternalError, "The notes store could not be reached. Try again.", {
					uri: uri.href,
				});
			}

			// Never answer an empty contents array for a missing note: the spec
			// requires -32602, which ResourceNotFoundError sends.
			if (!note) throw new ResourceNotFoundError(uri.href);

			return {
				contents: [{ uri: noteUri(note.id), mimeType: "text/markdown", text: noteAsMarkdown(note) }],
			};
		},
	);
}
