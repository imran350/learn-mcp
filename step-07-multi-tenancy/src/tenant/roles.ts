/** The two roles a person can have in a company. */
export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

/**
 * Better Auth's organization plugin stores roles as text, possibly several
 * separated by commas. This server has two: admin and member. The plugin's own
 * default creator role, owner, counts as admin; anything else is refused.
 */
export function toRole(stored: string): Role | undefined {
	const roles = new Set(stored.split(",").map((r) => r.trim()));
	if (roles.has("admin") || roles.has("owner")) return "admin";
	if (roles.has("member")) return "member";
	return undefined;
}
