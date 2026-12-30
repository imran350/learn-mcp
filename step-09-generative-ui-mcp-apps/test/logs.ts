import { vi } from "vitest";

export type Line = {
	company: string;
	user: string;
	app: string;
	requestId: string;
	tool?: string;
	outcome: string;
	code?: string;
	cause?: string;
	ms?: number;
};

/** Runs `run` and returns every "Tool call" line it logged, as data, and everything logged as raw text. */
export async function logOf(run: () => Promise<unknown>): Promise<{ lines: Line[]; raw: string }> {
	const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
	const calls: unknown[][] = [];
	try {
		await run();
		calls.push(...spies.flatMap((spy) => spy.mock.calls));
	} finally {
		vi.restoreAllMocks();
	}
	return { lines: calls.filter(([message]) => message === "Tool call").map(([, line]) => line as Line), raw: JSON.stringify(calls) };
}
