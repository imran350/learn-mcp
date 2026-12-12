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
	// Mcp-Name mirrors params.name (tools/call, prompts/get) or params.uri
	// (resources/read); the server rejects the request with 400 if it's missing.
	if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
	else if (typeof params.uri === "string") headers["Mcp-Name"] = params.uri;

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

type RpcReply<T> = { result?: T; error?: { code: number; message: string } };

/** Sends any MCP request and returns the JSON-RPC reply, result or error. */
async function rpc<T>(method: string, params: Record<string, unknown>): Promise<RpcReply<T>> {
	const response = await callMcp(nextId++, method, params);
	expect(response.status).toBe(200);
	return (await response.json()) as RpcReply<T>;
}

async function createNote(title: string, body: string, category?: string): Promise<Note> {
	const result = await callTool("create_note", category ? { title, body, category } : { title, body });
	expect(result.isError).toBeUndefined();
	return result.structuredContent as Note;
}

type ResourceList = { resources: { uri: string; name: string; title?: string; mimeType?: string }[] };
type ReadResult = { contents: { uri: string; mimeType?: string; text: string }[] };

describe("notes as resources", () => {
	it("publishes the note://{id} template", { timeout: SLOW_TEST_TIMEOUT_MS }, async () => {
		const reply = await rpc<{ resourceTemplates: { uriTemplate: string; name: string }[] }>(
			"resources/templates/list",
			{},
		);
		expect(reply.result?.resourceTemplates).toContainEqual(
			expect.objectContaining({ uriTemplate: "note://{id}", name: "note" }),
		);
	});

	it("lists a new note and reads its text back over MCP", async () => {
		const note = await createNote("Al-Noor price list", "Cartons at 450 rupees each until March.", "customer");

		const listed = await rpc<ResourceList>("resources/list", {});
		const entry = listed.result?.resources.find((r) => r.uri === `note://${note.id}`);
		expect(entry).toMatchObject({ name: note.id, title: note.title, mimeType: "text/markdown" });

		const read = await rpc<ReadResult>("resources/read", { uri: `note://${note.id}` });
		expect(read.error).toBeUndefined();
		const text = read.result?.contents[0]?.text ?? "";
		expect(text).toContain(note.title);
		expect(text).toContain("Category: customer");
		expect(text).toContain(note.body);
	});

	it("drops a deleted note from the list", async () => {
		const note = await createNote("Short-lived", "Delete me.");
		await callTool("delete_note", { id: note.id });

		const listed = await rpc<ResourceList>("resources/list", {});
		expect(listed.result?.resources.map((r) => r.uri)).not.toContain(`note://${note.id}`);
	});

	it("answers -32602 for a missing note, never empty contents", async () => {
		const read = await rpc<ReadResult>("resources/read", { uri: `note://note_${"0".repeat(32)}` });
		expect(read.result).toBeUndefined();
		expect(read.error?.code).toBe(-32602);
	});

	it("refuses a note:// address that isn't a note ID", async () => {
		const read = await rpc<ReadResult>("resources/read", { uri: "note://../secrets" });
		expect(read.result).toBeUndefined();
		expect(read.error?.code).toBe(-32602);
	});

	it("reports a damaged note as an internal error, not a crash", async () => {
		const id = `note_${"b".repeat(32)}`;
		await env.NOTES.put(`note:${id}`, "{not json");
		const read = await rpc<ReadResult>("resources/read", { uri: `note://${id}` });
		expect(read.error?.code).toBe(-32603);
		expect(read.error?.message).toContain("delete_note");
		await env.NOTES.delete(`note:${id}`);
	});
});

type PromptList = { prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] };
type PromptGet = { messages: { role: string; content: { type: string; text: string } }[] };

describe("summarize_notes prompt", () => {
	it("is listed with one optional tag argument", async () => {
		const listed = await rpc<PromptList>("prompts/list", {});
		const prompt = listed.result?.prompts.find((p) => p.name === "summarize_notes");
		expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag" })]);
		expect(prompt?.arguments?.[0]?.required).not.toBe(true);
	});

	it("tells the model to use the notes tools and resources", async () => {
		const got = await rpc<PromptGet>("prompts/get", { name: "summarize_notes" });
		const text = got.result?.messages[0]?.content.text ?? "";
		expect(got.result?.messages[0]?.role).toBe("user");
		expect(text).toContain("list_notes");
		expect(text).toContain("get_note");
		expect(text).toContain("note://");
		expect(text).toContain("all my notes");
	});

	it("narrows the summary to one category when a tag is given", async () => {
		const got = await rpc<PromptGet>("prompts/get", { name: "summarize_notes", arguments: { tag: "supplier" } });
		const text = got.result?.messages[0]?.content.text ?? "";
		expect(text).toContain('"supplier" category');
	});

	it("rejects a tag that isn't a note category", async () => {
		const got = await rpc<PromptGet>("prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } });
		expect(got.result).toBeUndefined();
		expect(got.error?.code).toBe(-32602);
	});
});

describe("list-changed notifications", () => {
	/** Reads SSE text from a stream until `needle` appears, or fails after a timeout. */
	async function readUntil(
		reader: ReadableStreamDefaultReader<Uint8Array>,
		needle: string,
		seen: { text: string },
	): Promise<void> {
		const decoder = new TextDecoder();
		const deadline = Date.now() + 5_000;
		while (!seen.text.includes(needle)) {
			if (Date.now() > deadline) throw new Error(`Timed out waiting for ${needle}. Got: ${seen.text}`);
			const { value, done } = await reader.read();
			if (done) throw new Error(`Stream ended before ${needle}. Got: ${seen.text}`);
			seen.text += decoder.decode(value, { stream: true });
		}
	}

	async function openListen(): Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>; seen: { text: string } }> {
		const listen = await callMcp(nextId++, "subscriptions/listen", {
			notifications: { resourcesListChanged: true },
		});
		expect(listen.status).toBe(200);
		expect(listen.headers.get("Content-Type")).toContain("text/event-stream");
		return { reader: (listen.body as ReadableStream<Uint8Array>).getReader(), seen: { text: "" } };
	}

	it("accepts a subscriptions/listen stream for resource list changes", { timeout: SLOW_TEST_TIMEOUT_MS }, async () => {
		const { reader, seen } = await openListen();
		try {
			// The ack echoes the filters the server honours. resourcesListChanged is
			// only honoured when the server declares resources.listChanged, which
			// the SDK does once the note template is registered.
			await readUntil(reader, "notifications/subscriptions/acknowledged", seen);
			expect(seen.text).toContain("resourcesListChanged");
		} finally {
			await reader.cancel();
		}
	});

	// Skipped on purpose: it documents a Workers limit, see NOTES.md. The SDK's
	// in-process bus writes the notice into the listen stream from inside the
	// create_note request, and workerd refuses I/O on another request's stream
	// ("Cannot perform I/O on behalf of a different request"), so the notice is
	// lost. Delivering it needs a Durable Object that owns the listen streams
	// (steps 11 and 15). Un-skip it when that lands.
	it.skip("tells an open subscriptions/listen stream when a note is created", { timeout: SLOW_TEST_TIMEOUT_MS }, async () => {
		const { reader, seen } = await openListen();
		try {
			await readUntil(reader, "notifications/subscriptions/acknowledged", seen);
			await createNote("Notify me", "A new note should reach the listener.");
			await readUntil(reader, "notifications/resources/list_changed", seen);
		} finally {
			await reader.cancel();
		}
	});
});
