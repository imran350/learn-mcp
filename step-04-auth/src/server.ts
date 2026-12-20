import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type { Caller } from "./auth/caller.ts";
import { type NotesChanged, NotesStore } from "./notes.ts";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListNotes } from "./tools/list-notes.ts";
import { registerWhoAmI } from "./tools/who-am-i.ts";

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
 *
 * `caller` is who is calling: user ID, the company chosen when they connected
 * (from the verified token) and their current role (from D1, this request).
 * It is built in index.ts after the token is verified, and every tool that
 * needs identity gets it from here, never from its own arguments.
 */
export function createServer(notesChanged: NotesChanged, caller: Caller): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-04",
		version: "0.4.0",
	});

	// The store wraps the NOTES KV binding from cloudflare.config.ts. Notes are
	// never kept in this Worker's memory: KV is the only copy.
	// It is scoped to this caller (their company and user, from the verified
	// token), so every tool and resource below sees only the caller's own notes.
	const store = new NotesStore(env.NOTES, caller);

	// The same notes, three ways: tools the model calls, resources the user or
	// host attaches, and a prompt the user picks.
	registerListNotes(server, store);
	registerGetNote(server, store);
	registerCreateNote(server, store, notesChanged);
	registerDeleteNote(server, store, notesChanged);

	registerNoteResources(server, store);

	registerSummarizeNotes(server);

	// Identity from the verified token and D1, never from the model.
	registerWhoAmI(server, caller);
	// Admin-only. Listed for everyone, but the handler checks the caller's
	// current role on every call: hiding a tool doesn't stop a direct call.
	registerListCompanyMembers(server, caller);

	return server;
}
