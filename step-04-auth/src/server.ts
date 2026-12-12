import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { type NotesChanged, NotesStore } from "./notes.ts";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListNotes } from "./tools/list-notes.ts";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this factory on every request, so nothing a request
 * touches outlives it. Never cache the returned server in module scope: one
 * Worker isolate serves many requests at once, and a shared server would mix
 * their state.
 *
 * `notesChanged` tells listening clients the note list moved. It comes from the
 * handler in index.ts, because the change feed belongs to the handler, not to
 * this short-lived server.
 */
export function createServer(notesChanged: NotesChanged): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-04",
		version: "0.4.0",
	});

	// The store wraps the NOTES KV binding from cloudflare.config.ts. Notes are
	// never kept in this Worker's memory: KV is the only copy.
	const store = new NotesStore(env.NOTES);

	// The same notes, three ways: tools the model calls, resources the user or
	// host attaches, and a prompt the user picks.
	registerListNotes(server, store);
	registerGetNote(server, store);
	registerCreateNote(server, store, notesChanged);
	registerDeleteNote(server, store, notesChanged);

	registerNoteResources(server, store);

	registerSummarizeNotes(server);

	return server;
}
