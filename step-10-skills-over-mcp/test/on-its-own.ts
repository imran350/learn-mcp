import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "cloudflare:workers";

/**
 * EVERY TEST STARTS CLEAN, whatever happened to the one before it.
 *
 * A test that stops half-way, such as when the network drops, never reaches its
 * own cleanup. And Vitest only stops WAITING for a test that times out: its code
 * runs on in the background, into the next test. Both have happened here, and
 * both made a later test lie. A company read back settings that a stopped test
 * had put in its cache, which looked like a leak from another company, and an
 * order was saved in the middle of a test that counts orders.
 *
 * So test/setup.ts runs every test inside onItsOwn(), which clears what is left
 * BEFORE the test, and lets the next one start only once this one's work has ended.
 */

interface RunningTest {
	over: boolean;
	/** Everything this test has started that hasn't ended yet. */
	work: Set<Promise<void>>;
}

const running = new AsyncLocalStorage<RunningTest>();

/**
 * Starts some work as part of the current test. Every helper that calls the
 * server or opens a database goes through this. Once the test is over it starts
 * nothing more, so a test that timed out stops at its next step.
 */
export async function partOfTest<T>(start: () => Promise<T>): Promise<T> {
	const test = running.getStore();
	// A beforeAll belongs to no test.
	if (!test) return start();
	if (test.over) throw new Error("This test is already over, so it can't start anything else.");
	const work = start();
	const ended: Promise<void> = work.then(() => {}, () => {}).then(() => void test.work.delete(ended));
	test.work.add(ended);
	return work;
}

const leftToUndo: (() => Promise<unknown>)[] = [];

/**
 * For a test that changes something other tests use. Call it BEFORE the change.
 * `undo` runs before the next test, also when this one stops half-way. If it
 * fails, because the network is still down, the next test fails with that error
 * instead of a misleading one, and the one after it tries again.
 */
export const undoBeforeNextTest = (undo: () => Promise<unknown>): void => void leftToUndo.push(undo);

/** Runs one test (see test/setup.ts). */
export async function onItsOwn(runTest: () => Promise<void>): Promise<void> {
	const test: RunningTest = { over: false, work: new Set() };
	await running.run(test, async () => {
		const { keys } = await env.SETTINGS_CACHE.list();
		await Promise.all(keys.map(({ name }) => env.SETTINGS_CACHE.delete(name)));
		for (let undo = leftToUndo.at(-1); undo; undo = leftToUndo.at(-1)) {
			await undo();
			leftToUndo.pop();
		}
		try {
			await runTest();
		} finally {
			test.over = true;
			while (test.work.size > 0) await Promise.all(test.work);
			// One turn more, so its own `finally` blocks have put everything back.
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	});
}
