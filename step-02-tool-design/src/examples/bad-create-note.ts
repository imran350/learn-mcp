import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { newNoteId, type NotesStore } from "../notes.ts";

// ⚠️ A DELIBERATELY BAD version of create_note, for comparison only.
// server.ts never imports this file, so it is never offered to Claude or
// ChatGPT. Compare it with src/tools/create-note.ts and read
// tool-design-comparison.md for why each choice below hurts.

export function registerBadCreateNote(server: McpServer, store: NotesStore): void {
	server.registerTool(
		// Vague name: "save" what? A note, a file, a setting, a draft order?
		"save",
		{
			// No title, no description, no annotations.
			// Loose schema: any string of any length, no .describe() hints, and a
			// free-text "type" instead of an enum of the categories we support.
			inputSchema: z.object({
				text: z.string(),
				type: z.string().optional(),
			}),
		},
		async ({ text, type }) => {
			// Throws on bad input instead of returning a recoverable error, and the
			// message doesn't say what the valid values are.
			if (!["customer", "order", "supplier", "product", "general"].includes(type ?? "general")) {
				throw new Error("bad type");
			}

			// The whole text becomes the title AND the body, so there's no way to
			// give a note a short title, and nothing limits its size.
			const id = newNoteId();
			await store.create({
				id,
				title: text,
				body: text,
				// A cast to silence TypeScript, because the schema didn't check it.
				category: (type ?? "general") as "general",
				createdAt: new Date().toISOString(),
			});

			// A bare "ok": no ID, so the model can't read or delete what it made.
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}
