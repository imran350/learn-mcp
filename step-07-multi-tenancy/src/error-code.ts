/**
 * What is safe to log about a failure: Postgres's five-character code (such as
 * 23505, or 57014 for a query that ran too long), a network code such as
 * ECONNREFUSED, or else the error's class. Never the message or the error
 * itself: Postgres puts row values in them ("Key (email)=(...) exists").
 */
export function errorCode(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
	return error instanceof Error ? error.name : "unknown";
}
