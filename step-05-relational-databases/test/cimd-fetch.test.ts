import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, MAX_METADATA_BYTES, MetadataFetchError } from "../src/auth/cimd-fetch.ts";

// Our Workers fetcher for Client ID Metadata Documents. The network is replaced
// by a fake fetch, so these tests check our rules, not someone's server.

const DOC_URL = "https://client.example.com/oauth/client.json";
const DOC = { client_id: DOC_URL, client_name: "Example", redirect_uris: ["https://client.example.com/cb"] };

/** Replaces fetch for one test and records the requests it saw. */
function fakeNetwork(respond: (request: Request) => Response): Request[] {
	const seen: Request[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		seen.push(request);
		return respond(request);
	});
	return seen;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("redirects are refused, never followed", () => {
	for (const status of [301, 302, 303, 307, 308]) {
		it(`refuses a ${status} redirect`, async () => {
			const seen = fakeNetwork(
				() => new Response(null, { status, headers: { Location: "https://169.254.169.254/latest/meta-data/" } }),
			);
			const fetching = fetchClientMetadataResource(DOC_URL);
			await expect(fetching).rejects.toBeInstanceOf(MetadataFetchError);
			await expect(fetching).rejects.toThrow(`(${status}); redirects are refused`);
			// Exactly one request, to the original URL, asking not to follow.
			expect(seen).toHaveLength(1);
			expect(seen[0]?.url).toBe(DOC_URL);
			expect(seen[0]?.redirect).toBe("manual");
		});
	}
});

describe("revalidation", () => {
	it("passes 304 Not Modified through, keeping cimd()'s If-None-Match", async () => {
		const seen = fakeNetwork(() => new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
		const response = await fetchClientMetadataResource(DOC_URL, { headers: { "If-None-Match": '"v1"' } });
		expect(response.status).toBe(304);
		expect(response.headers.get("ETag")).toBe('"v1"');
		expect(seen[0]?.headers.get("If-None-Match")).toBe('"v1"');
	});

	it("returns a 200 document with its body and headers", async () => {
		fakeNetwork(() => Response.json(DOC, { headers: { "Cache-Control": "max-age=3600", ETag: '"v1"' } }));
		const response = await fetchClientMetadataResource(DOC_URL);
		expect(response.status).toBe(200);
		expect(response.headers.get("ETag")).toBe('"v1"');
		expect(await response.json()).toEqual(DOC);
	});
});

describe("limits", () => {
	it("refuses a body larger than the limit, even without Content-Length", async () => {
		const big = new Uint8Array(MAX_METADATA_BYTES + 1);
		fakeNetwork(() => new Response(new ReadableStream({ start: (c) => (c.enqueue(big), c.close()) })));
		await expect(fetchClientMetadataResource(DOC_URL)).rejects.toThrow("larger than");
	});

	it("refuses early when Content-Length says it's too large", async () => {
		fakeNetwork(() => new Response("{}", { headers: { "Content-Length": String(MAX_METADATA_BYTES + 1) } }));
		await expect(fetchClientMetadataResource(DOC_URL)).rejects.toThrow("larger than");
	});

	it("sends a timeout signal with every request", async () => {
		const seen = fakeNetwork(() => Response.json(DOC));
		await fetchClientMetadataResource(DOC_URL);
		expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
	});
});

describe("URLs refused before any request leaves the Worker", () => {
	const cases: Array<[string, string]> = [
		["http://client.example.com/client.json", "HTTPS"],
		["https://user:pass@client.example.com/client.json", "credentials"],
		["https://10.0.0.1/client.json", "IP address"],
		// The URL parser turns these into 127.0.0.1, which is then refused.
		["https://2130706433/client.json", "IP address"],
		["https://0x7f.1/client.json", "IP address"],
		["https://[::1]/client.json", "IP address"],
		["https://localhost/client.json", "public host"],
		["https://intranet/client.json", "public host"],
		["https://metadata.google.internal/client.json", "public host"],
		["https://printer.local/client.json", "public host"],
	];
	for (const [url, reason] of cases) {
		it(`refuses ${url}`, async () => {
			const seen = fakeNetwork(() => Response.json(DOC));
			await expect(fetchClientMetadataResource(url)).rejects.toThrow(reason);
			expect(seen).toHaveLength(0);
		});
	}
});
