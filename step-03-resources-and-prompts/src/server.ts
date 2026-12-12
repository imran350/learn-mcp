import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { NotesStore } from "./notes.ts";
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
 */
export function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-03",
		version: "0.3.0",
	});

	// The store wraps the NOTES KV binding from cloudflare.config.ts. Notes are
	// never kept in this Worker's memory: KV is the only copy.
	const store = new NotesStore(env.NOTES);

	registerListNotes(server, store);
	registerGetNote(server, store);
	registerCreateNote(server, store);
	registerDeleteNote(server, store);

	return server;
}
