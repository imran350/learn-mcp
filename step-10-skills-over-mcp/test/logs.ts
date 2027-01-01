import { vi } from "vitest";

export type Line = {
	company: string;
	user: string;
	app: string;
	requestId: string;
	tool?: string;
	method?: string;
	skill?: string;
	outcome: string;
	code?: string;
	cause?: string;
	ms?: number;
};

/** Runs `run` and returns the lines it logged about tools and about skills, as data, and everything logged as raw text. */
export async function logOf(run: () => Promise<unknown>): Promise<{ lines: Line[]; skillLines: Line[]; raw: string }> {
	const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
	const calls: unknown[][] = [];
	try {
		await run();
		calls.push(...spies.flatMap((spy) => spy.mock.calls));
	} finally {
		vi.restoreAllMocks();
	}
	const about = (what: string) => calls.filter(([message]) => message === what).map(([, line]) => line as Line);
	return { lines: about("Tool call"), skillLines: about("Skill request"), raw: JSON.stringify(calls) };
}
