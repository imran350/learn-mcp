import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Policy } from "../src/search/policy-documents.ts";
import { splitPolicy } from "../src/search/policy-text.ts";

const POLICIES = join(import.meta.dirname, "..", "policies");

/** Every policy in one folder of policies/. The file's name is the document's ID: discounts.md is "discounts". */
export function readPolicies(set: string): Policy[] {
	const files = readdirSync(join(POLICIES, set)).filter((name) => name.endsWith(".md")).sort();
	if (files.length === 0) throw new Error(`policies/${set} has no .md files.`);
	return files.map((file) => {
		try {
			return { documentId: basename(file, ".md"), ...splitPolicy(readFileSync(join(POLICIES, set, file), "utf8")) };
		} catch (error) {
			throw new Error(`policies/${set}/${file}: ${error instanceof Error ? error.message : String(error)}`);
		}
	});
}
