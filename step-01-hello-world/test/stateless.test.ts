import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// These tests run inside the Workers runtime (workerd) through
// @cloudflare/vitest-plugin, and call the real Worker from src/index.ts.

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

type GreetResponse = {
	id: number;
	result: { structuredContent: { greeting: string }; isError?: boolean };
};

// The first requests in a fresh test runtime load the whole MCP bundle, and
// here 20 do it at once, which can pass Vitest's 5-second default on a busy
// machine. A real failure shows up as wrong names or 500s, not slowness.
const CONCURRENT_TEST_TIMEOUT_MS = 20_000;

describe("stateless /mcp server", () => {
	it("keeps 20 concurrent greet calls apart", { timeout: CONCURRENT_TEST_TIMEOUT_MS }, async () => {
		const names = Array.from({ length: 20 }, (_, i) => `Person ${i + 1}`);

		// Start all 20 requests before awaiting any, so they overlap in one isolate.
		const responses = await Promise.all(
			names.map((name, i) =>
				callMcp(i + 1, "tools/call", { name: "greet", arguments: { name } }),
			),
		);

		for (const [i, response] of responses.entries()) {
			expect(response.status).toBe(200);
			const body = (await response.json()) as GreetResponse;

			// Each reply must belong to its own request and carry its own name.
			expect(body.id).toBe(i + 1);
			expect(body.result.isError).toBeUndefined();
			expect(body.result.structuredContent.greeting).toBe(
				`Hello, ${names[i]}! Welcome to Stockroom.`,
			);
		}
	});

	it("returns 404 outside /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/");
		expect(response.status).toBe(404);
	});
});
