import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { workersAiRest } from "../../scripts/workers-ai-rest.ts";
import { chooseEmbedder, DIMENSIONS, EmbeddingError, TEST_MODEL, toVector, WORKERS_AI_MODEL } from "../../src/search/embeddings.ts";
import { workerEmbedder } from "../../src/search/worker-embedder.ts";

/** An embedding of the right length. */
const good = (first = 1) => [first, ...new Array<number>(DIMENSIONS - 1).fill(0)];
/** The real embedder, with bge-m3 replaced by a fixed answer. */
const answering = (answer: unknown) => chooseEmbedder("workers-ai", async () => answer);

describe("an embedder", () => {
	it("gives one embedding per text, in order, and says which model made them", async () => {
		const embedder = answering({ shape: [2, DIMENSIONS], data: [good(1), good(2)], pooling: "cls" });
		expect(embedder.model).toBe(WORKERS_AI_MODEL);
		expect(await embedder.embed(["one", "two"])).toEqual([good(1), good(2)]);
	});

	it.each([
		["one number too few", { data: [good(), good().slice(1)] }, "Embedding 2 of 2 from @cf/baai/bge-m3 has 1023 numbers, not 1024."],
		["one number too many", { data: [[...good(), 0], good()] }, "Embedding 1 of 2 from @cf/baai/bge-m3 has 1025 numbers, not 1024."],
		["another model's 768 numbers", { data: [good().slice(256), good().slice(256)] }, "has 768 numbers, not 1024"],
		["an empty embedding", { data: [good(), []] }, "has 0 numbers, not 1024"],
		["an embedding of all zeros", { data: [good(), good(0)] }, "Embedding 2 of 2 from @cf/baai/bge-m3 is all zeros."],
		["fewer embeddings than texts", { data: [good()] }, "gave 1 embeddings for 2 texts"],
		["more embeddings than texts", { data: [good(), good(), good()] }, "gave 3 embeddings for 2 texts"],
		["a number that is NaN", { data: [good(), good(Number.NaN)] }, "no usable list of embeddings"],
		["a number that is text", { data: [good(), ["1", ...good().slice(1)]] }, "no usable list of embeddings"],
		["an answer to a batch job", { request_id: "abc" }, "no usable list of embeddings"],
		["nothing", undefined, "no usable list of embeddings"],
	])("refuses %s", async (_what, answer, message) => {
		const embedding = answering(answer).embed(["the first secret text", "the second secret text"]);
		await expect(embedding).rejects.toThrow(EmbeddingError);
		await expect(embedding).rejects.toThrow(message);
		await expect(embedding).rejects.not.toThrow(/secret/);
	});

	it("turns a model that fails into an EmbeddingError, never into an empty answer", async () => {
		const embedder = chooseEmbedder("workers-ai", () => Promise.reject(new Error("4006: over the daily limit")));
		await expect(embedder.embed(["a"])).rejects.toMatchObject({ name: "EmbeddingError", message: "@cf/baai/bge-m3 didn't answer: 4006: over the daily limit" });
	});

	it("refuses an empty text before asking the model", async () => {
		const run = vi.fn();
		await expect(chooseEmbedder("workers-ai", run).embed(["a", " \n"])).rejects.toThrow("An empty text has no meaning");
		expect(run).not.toHaveBeenCalled();
	});

	it("sends many texts in batches, and keeps their order", async () => {
		const sizes: number[] = [];
		const embedder = chooseEmbedder("workers-ai", async (texts) => {
			sizes.push(texts.length);
			return { data: texts.map((text) => good(Number(text))) };
		});
		const embeddings = await embedder.embed(Array.from({ length: 120 }, (_, i) => String(i + 1)));
		expect(sizes).toEqual([50, 50, 20]);
		expect(embeddings.map((e) => e[0])).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
		expect(await embedder.embed([])).toEqual([]);
	});

	it("is never picked by default: an EMBEDDER that is missing or misspelled is an error", () => {
		for (const name of [undefined, "", "Test", "bge-m3"]) expect(() => chooseEmbedder(name, vi.fn())).toThrow('EMBEDDER must be "workers-ai" or "test"');
	});

	it("writes an embedding as pgvector reads it", () => {
		expect(toVector([0.5, -1, 1e-7])).toBe("[0.5,-1,1e-7]");
	});
});

// Where FNV-1a puts "discount" among the 1,024 numbers, worked out with another program.
const DISCOUNT_POSITION = 94;

describe("the test embedder", () => {
	const embedder = chooseEmbedder("test", () => Promise.reject(new Error("The test embedder asked the real model.")));
	const similarity = async (a: string, b: string) => {
		const [x = [], y = []] = await embedder.embed([a, b]);
		return x.reduce((sum, n, i) => sum + n * (y[i] ?? 0), 0);
	};

	it("is what this test run's server uses, and never touches the AI binding", async () => {
		expect(env.EMBEDDER).toBe("test");
		expect(workerEmbedder().model).toBe(TEST_MODEL);
		expect((await workerEmbedder().embed(["a discount"]))[0]).toHaveLength(DIMENSIONS);
	});

	it("gives the same text the same embedding, of length 1, every time", async () => {
		const [first = []] = await embedder.embed(["Opened goods can't be returned."]);
		expect((await embedder.embed(["Opened goods can't be returned."]))[0]).toEqual(first);
		expect(Math.hypot(...first)).toBeCloseTo(1, 10);
		// Fixed, so a change to the hash can't quietly move the results that CI expects.
		expect((await embedder.embed(["discount"]))[0]?.indexOf(1)).toBe(DISCOUNT_POSITION);
	});

	it("puts texts that share telling words close together, and others far apart", async () => {
		expect(await similarity("Opened goods can't be returned.", "opened GOODS, returned?")).toBeGreaterThan(0.8);
		expect(await similarity("What discount can I give?", "Discounts")).toBeGreaterThan(0.5);
		expect(await similarity("What discount can I give?", "Who pays for flights to a trade fair?")).toBeLessThan(0.1);
		// Only common words in both.
		expect(await similarity("What is it for?", "The drill is for a wall.")).toBe(0);
	});

	it("still gives an embedding when a text has no telling word, or no word at all", async () => {
		for (const text of ["What is it?", "???", "!"]) expect((await embedder.embed([text]))[0]).toHaveLength(DIMENSIONS);
	});
});

describe("bge-m3 over the REST API, for npm run embed", () => {
	const ACCOUNT = "0123456789abcdef0123456789abcdef";
	const TOKEN = "a-made-up-token";
	const reply = (status: number, body: unknown) => vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json(body, { status }));

	it("sends the texts to the model, with cutting off long ones turned off", async () => {
		const send = reply(200, { success: true, errors: [], messages: [], result: { data: [good()] } });
		const embedder = chooseEmbedder("workers-ai", workersAiRest({ accountId: ACCOUNT, token: TOKEN }, send as typeof fetch));
		expect(await embedder.embed(["1. A rule."])).toEqual([good()]);
		const [url, init] = send.mock.calls[0] ?? [];
		expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/baai/bge-m3`);
		expect(JSON.parse(String(init?.body))).toEqual({ text: ["1. A rule."], truncate_inputs: false });
		expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
	});

	it.each([
		[401, { success: false, errors: [{ code: 10000, message: "Authentication error" }] }, /HTTP 401, Authentication error \(10000\)\. The token needs the permissions/],
		[429, { success: false, errors: [{ code: 3036, message: "Daily limit" }] }, /HTTP 429, Daily limit \(3036\)\.$/],
		[200, { success: false, errors: [], result: { data: [good()] } }, /HTTP 200, no reason given/],
		[502, "not the usual answer", /HTTP 502, no reason given/],
	])("turns HTTP %i into an error that says why, without the token", async (status, body, message) => {
		const failed = workersAiRest({ accountId: ACCOUNT, token: TOKEN }, reply(status, body) as typeof fetch)(["a"]);
		await expect(failed).rejects.toThrow(message);
		await expect(failed).rejects.not.toThrow(TOKEN);
	});

	it("refuses a missing or unfilled token or account ID before sending anything", () => {
		expect(() => workersAiRest({ accountId: undefined, token: TOKEN })).toThrow("WORKERS_AI_ACCOUNT_ID");
		expect(() => workersAiRest({ accountId: "replace-with-your-account-id", token: TOKEN })).toThrow("WORKERS_AI_ACCOUNT_ID");
		expect(() => workersAiRest({ accountId: ACCOUNT, token: undefined })).toThrow("WORKERS_AI_API_TOKEN");
		expect(() => workersAiRest({ accountId: ACCOUNT, token: "replace-with-your-workers-ai-token" })).toThrow("WORKERS_AI_API_TOKEN");
	});
});
