import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { partOfTest, undoBeforeNextTest } from "./on-its-own.ts";

// These tests run in order, in pairs: the first one stops half-way (which is what
// it.fails expects), and the second one checks that nothing of it is left.

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const KEY = "org:left-behind:settings";
const happened: string[] = [];
const step = (what: string, ms = 0) => partOfTest(() => wait(ms).then(() => void happened.push(what)));

describe("a test that stops half-way", () => {
	it.fails("because a call fails: its cache entry stays, and another call is still running", async () => {
		await env.SETTINGS_CACHE.put(KEY, "from the test that stopped");
		await Promise.all([step("a slow call ended", 200), partOfTest(() => Promise.reject(new Error("the connection dropped")))]);
	});

	it("leaves no cache entry and no running call for the next one", async () => {
		expect(await env.SETTINGS_CACHE.get(KEY)).toBeNull();
		expect(happened).toEqual(["a slow call ended"]);
	});

	let shared = "as every test expects it";
	it.fails("after changing something that other tests use", async () => {
		undoBeforeNextTest(async () => void (shared = "as every test expects it"));
		shared = "changed";
		throw new Error("the connection dropped");
	});

	it("has that change undone before the next one starts", () => {
		expect(shared).toBe("as every test expects it");
	});

	it.fails("because it takes too long: Vitest goes on, and so does the test's own code", { timeout: 50 }, async () => {
		happened.length = 0;
		try {
			await step("the call it was waiting for ended", 200);
			await step("the next call, which must never start");
		} finally {
			happened.push("it put everything back");
		}
	});

	it("can't start another call, and has ended before the next one starts", () => {
		expect(happened).toEqual(["the call it was waiting for ended", "it put everything back"]);
	});
});
