import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// These tests run inside the Workers runtime (workerd) through
// @cloudflare/vitest-plugin, and call the real Worker from src/index.ts.
// NOTES is a simulated KV namespace, so nothing touches your Cloudflare account.

const PROTOCOL_VERSION = "2026-07-28";

/** Sends one stateless MCP request to /mcp, the way a 2026-07-28 client does. */
async function callMcp(
	id: number,
	method: string,
	params: Record<string, unknown>,
): Promise<Response> {
	const headers: Record<string, string> = {
		// Real clients always send Host. The handler checks it (to block DNS
		// rebinding attacks on a local server) and answers 403 when it's missing.
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		// The spec repeats the method (and tool name) in headers so gateways can
		// route without reading the body; the server checks they match the body.
		"Mcp-Method": method,
	};
	if (typeof params.name === "string") headers["Mcp-Name"] = params.name;

	return exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				// No handshake: every request carries its version and capabilities.
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" },
				},
			},
		}),
	});
}

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};

let nextId = 1000;

/** Calls one tool and returns its result, failing the test on a non-200. */
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const response = await callMcp(nextId++, "tools/call", { name, arguments: args });
	expect(response.status).toBe(200);
	const body = (await response.json()) as { result?: ToolResult; error?: { message: string } };
	// A schema rejection comes back as a tool error result, not a JSON-RPC error.
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

type Note = { id: string; title: string; body: string; category: string; createdAt: string };

// The first request in a fresh test runtime loads the whole MCP bundle, which
// can pass Vitest's 5-second default on a cold or busy machine, and the
// concurrent test sends 20 at once. A real failure shows up as wrong titles or
// 500s, not slowness.
const SLOW_TEST_TIMEOUT_MS = 20_000;

describe("notes tools", () => {
	it("lists exactly the four notes tools", { timeout: SLOW_TEST_TIMEOUT_MS }, async () => {
		const response = await callMcp(1, "tools/list", {});
		const body = (await response.json()) as { result: { tools: { name: string }[] } };
		expect(body.result.tools.map((t) => t.name).sort()).toEqual([
			"create_note",
			"delete_note",
			"get_note",
			"list_notes",
		]);
	});

	it("creates, lists, reads and deletes a note through KV", async () => {
		const created = await callTool("create_note", {
			title: "Call back Al-Noor Traders",
			body: "They want a quote for 200 cartons by Friday.",
			category: "customer",
		});
		expect(created.isError).toBeUndefined();
		const note = created.structuredContent as Note;
		expect(note.id).toMatch(/^note_[0-9a-f]{32}$/);

		const listed = await callTool("list_notes", {});
		const summaries = (listed.structuredContent as { notes: Note[] }).notes;
		expect(summaries.map((n) => n.id)).toContain(note.id);
		// list_notes stays small: summaries never carry the body.
		expect(summaries.find((n) => n.id === note.id)).not.toHaveProperty("body");

		const read = await callTool("get_note", { id: note.id });
		expect(read.structuredContent).toEqual(note);

		const deleted = await callTool("delete_note", { id: note.id });
		expect(deleted.structuredContent).toEqual({ id: note.id, title: note.title });

		const gone = await callTool("get_note", { id: note.id });
		expect(gone.isError).toBe(true);
		expect(gone.content[0]?.text).toContain("list_notes");
	});

	it("defaults the category to general", async () => {
		const created = await callTool("create_note", { title: "Misc", body: "Something to remember." });
		expect((created.structuredContent as Note).category).toBe("general");
	});

	it("rejects bad input before it reaches KV", async () => {
		const badId = await callTool("get_note", { id: "my-note" });
		expect(badId.isError).toBe(true);

		const badCategory = await callTool("create_note", { title: "x", body: "y", category: "random" });
		expect(badCategory.isError).toBe(true);

		const emptyTitle = await callTool("create_note", { title: "   ", body: "y" });
		expect(emptyTitle.isError).toBe(true);
	});

	it("explains invalid input so the model can fix the call", async () => {
		const result = await callTool("create_note", { title: "x", body: "y", category: "random" });
		expect(result.isError).toBe(true);
		// The field and the allowed values, not a stack trace.
		expect(result.content[0]?.text).toContain("category");
		expect(result.content[0]?.text).toContain("general");
	});

	it("reports a damaged note clearly and still lets it be deleted", async () => {
		const id = `note_${"a".repeat(32)}`;
		await env.NOTES.put(`note:${id}`, "{not json");

		const read = await callTool("get_note", { id });
		expect(read.isError).toBe(true);
		expect(read.content[0]?.text).toContain("damaged");
		expect(read.content[0]?.text).not.toContain("JSON");

		const deleted = await callTool("delete_note", { id });
		expect(deleted.isError).toBeUndefined();
		expect(await env.NOTES.get(`note:${id}`)).toBeNull();
	});

	it("says when a cursor page is empty instead of 'No notes found'", async () => {
		const result = await callTool("list_notes", { cursor: "not-a-real-cursor" });
		// Local KV returns an empty page; production KV rejects the cursor. Both
		// must tell the model what to do next.
		expect(result.content[0]?.text).toMatch(/No more notes|cursor is not valid/);
	});

	it("pages through notes with a cursor", async () => {
		for (const n of [1, 2, 3]) {
			await callTool("create_note", { title: `Paging ${n}`, body: "x" });
		}
		const first = (await callTool("list_notes", { limit: 2 })).structuredContent as {
			notes: Note[];
			nextCursor?: string;
		};
		expect(first.notes).toHaveLength(2);
		expect(first.nextCursor).toBeTypeOf("string");

		const second = (await callTool("list_notes", { limit: 2, cursor: first.nextCursor })).structuredContent as {
			notes: Note[];
		};
		const firstIds = first.notes.map((n) => n.id);
		expect(second.notes.every((n) => !firstIds.includes(n.id))).toBe(true);
	});

	it("keeps 20 concurrent create_note calls apart", { timeout: SLOW_TEST_TIMEOUT_MS }, async () => {
		const titles = Array.from({ length: 20 }, (_, i) => `Concurrent ${i + 1}`);

		// Start all 20 requests before awaiting any, so they overlap in one isolate.
		const results = await Promise.all(titles.map((title) => callTool("create_note", { title, body: title })));

		const ids = new Set<string>();
		for (const [i, result] of results.entries()) {
			const note = result.structuredContent as Note;
			// Each reply carries its own title, and every note gets its own ID.
			expect(note.title).toBe(titles[i]);
			ids.add(note.id);

			// And each one is really in KV, not just in the reply.
			const read = await callTool("get_note", { id: note.id });
			expect((read.structuredContent as Note).body).toBe(titles[i]);
		}
		expect(ids.size).toBe(20);
	});

	it("returns 404 outside /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/");
		expect(response.status).toBe(404);
	});
});
