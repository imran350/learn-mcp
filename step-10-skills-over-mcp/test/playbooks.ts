import { expect } from "vitest";
import type { CompanyPlaybook } from "../src/playbook.ts";
import { callMcp } from "./helpers.ts";
import { type Entry, manifestOf, PLAYBOOK, savedIn } from "./skill-files.ts";

export type Reply = { result?: Record<string, unknown>; error?: { code: number; message: string } };

export async function askMcp(token: string, method: string, params: Record<string, unknown> = {}): Promise<Reply> {
	return (await callMcp(token, 1, method, params)).json();
}

/**
 * This person's company playbook, through all three ways an app gets it:
 * skills/list, skills/get and resources/read. Fails unless they agree, down to
 * the digest, and unless no shared cache may keep any of them.
 */
export async function playbookOf(token: string): Promise<{ digest: string; text: string; saved: CompanyPlaybook }> {
	const [list, get, read] = [await askMcp(token, "skills/list"), await askMcp(token, "skills/get", { uri: PLAYBOOK }), await askMcp(token, "resources/read", { uri: PLAYBOOK })];
	for (const reply of [list, get, read]) expect(reply).toMatchObject({ result: { cacheScope: "private", ttlMs: 60_000 } });

	const entry = (list.result?.skills as Entry[]).find((skill) => skill.uri === PLAYBOOK);
	expect(get.result?.skill).toEqual(entry);
	const text = (read.result?.contents as { text: string }[])[0]?.text ?? "";
	const file = await manifestOf(PLAYBOOK, text);
	expect(entry?.resources).toEqual([file]);
	return { digest: file.digest, text, saved: savedIn(text) };
}
