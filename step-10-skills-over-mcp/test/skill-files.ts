import type { CompanyPlaybook } from "../src/playbook.ts";

// For reading a skill the way an app does. No imports that need a database.

export const REVIEW = "skill://monthly-sales-review/SKILL.md";
export const PLAYBOOK = "skill://company-playbook/SKILL.md";

/** One skill in skills/list, or from skills/get. */
export interface Entry {
	uri: string;
	frontmatter: { name: string };
	resources: { uri: string; digest: string; size: number }[];
}

/** What an app works out for a file it has read, to compare with the entry. */
export async function manifestOf(uri: string, text: string): Promise<Entry["resources"][number]> {
	const bytes = new TextEncoder().encode(text);
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	return { uri, digest: `sha256:${[...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`, size: bytes.length };
}

/** The data in a company-playbook skill. Fails unless it is one JSON block, at the very end. */
export function savedIn(text: string): CompanyPlaybook {
	const block = /\n```json\n([\s\S]*)\n```\n$/.exec(text)?.[1];
	if (block === undefined || block.includes("```")) throw new Error("The playbook doesn't end with one block of data.");
	return JSON.parse(block) as CompanyPlaybook;
}
