import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { embedPolicy, replacePolicy } from "../search/policy-documents.ts";
import { POLICY_LIMITS, PolicyFormatError, type PolicyText, splitPolicy } from "../search/policy-text.ts";
import { workerEmbedder } from "../search/worker-embedder.ts";
import type { ToolContext } from "./context.ts";
import { adminOnly, type RunTool, toolError } from "./errors.ts";

const { characters, rules, ruleCharacters } = POLICY_LIMITS;
const LIMITS = `at most ${characters} characters and ${rules} rules, and at most ${ruleCharacters} characters in one rule`;

const inputSchema = z.strictObject({
	document: z
		.string()
		.max(64)
		.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'document must be lower-case words joined by hyphens, such as "credit-terms".')
		.describe("The document's ID, which answers cite, such as 'discounts' or 'credit-terms'. To replace a document, use exactly the ID that search_sales_policy shows for it."),
	// No maximum here: the splitter checks every limit, so an admin gets one
	// clear sentence about it, and a member gets the refusal first.
	text: z
		.string()
		.min(1)
		.describe(`The whole document, word for word: a title line such as '# Returns', then the rules, each starting on its own line with a number, such as '1. '. It can have ${LIMITS}.`),
});

const outputSchema = z.object({
	document: z.string(),
	title: z.string(),
	rules: z.number().int().describe("How many rules were saved. Each can now be found and cited on its own."),
	previousRules: z.number().int().nullable().describe("How many rules the version it replaced had. Null means that the company had no document with this ID."),
});

/** Saves a whole policy document for the company, in place of the version it had. */
export function registerAddPolicyDocument(server: McpServer, ctx: ToolContext, run: RunTool): void {
	server.registerTool(
		"add_policy_document",
		{
			title: "Add or replace a sales policy",
			description:
				"Save one of the user's company's own sales policies, for everyone in it, so that search_sales_policy can find and cite its rules. If the company already has a document with this ID, the new text replaces all of it, and the old version isn't kept. So send the whole document, never only the rules that changed, and only when the user has asked for this and has seen the exact text. Each numbered rule is found on its own, so an exception must be inside the rule it belongs to. If the user's text has no title or no numbered rules, show them a version that does and wait for their yes. Never change an amount or a condition yourself. Only company admins may use this; for anyone else it returns a permission error, so don't retry it for a member.",
			inputSchema,
			outputSchema,
			// Destructive: it replaces the old version, which isn't kept anywhere.
			// Idempotent: the same document again leaves the same rules.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ document, text }) =>
			run(
				"add_policy_document",
				"Either the whole new version was saved or nothing changed, so it is safe to send the same document again. If it fails again, tell the user to try later.",
				async () => {
					const refused = adminOnly(ctx, "add or replace sales policies");
					if (refused) return refused;

					let policy: PolicyText;
					try {
						policy = splitPolicy(text);
					} catch (error) {
						if (error instanceof PolicyFormatError) return toolError(`Nothing was saved. ${error.message}`);
						throw error;
					}

					// Before the transaction opens: waiting for the model inside it would
					// hold a connection, and the lock on this document.
					const embedded = await embedPolicy(workerEmbedder(), { documentId: document, ...policy });
					const previousRules = await ctx.forTenant((db) => replacePolicy(db, embedded, ctx.userId), { write: true });

					const { title } = policy;
					const saved = policy.rules.length;
					const effect =
						previousRules === null
							? "It is a new document, so nothing was replaced. If the user meant to replace one, its ID is different and its old rules still count: tell them."
							: `It replaced the version with ${count(previousRules)}, which is gone.`;
					return {
						content: [{ type: "text", text: `Saved ${JSON.stringify(title)} as ${document}, with ${count(saved)}. ${effect}` }],
						structuredContent: { document, title, rules: saved, previousRules },
					};
				},
			),
	);
}

const count = (n: number): string => (n === 1 ? "1 rule" : `${n} rules`);
