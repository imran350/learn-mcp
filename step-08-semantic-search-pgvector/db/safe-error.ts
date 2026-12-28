/**
 * An error's text, for scripts that print it, without any row in it.
 *
 * Postgres puts row values in `detail` ("Key (org_id, email)=(..., ...)
 * already exists") and, for bad data, in the message itself (`invalid input
 * syntax for type integer: "..."`). Node prints both when a script fails. This
 * keeps the code and, unless it is about bad data (class 22), the message.
 */
export function safeDbError(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code === "string" && /^22[0-9A-Z]{3}$/.test(code)) return `a value in the data was refused (Postgres code ${code})`;
	const message = error instanceof Error ? error.message : String(error);
	return typeof code === "string" ? `${message} (${code})` : message;
}
