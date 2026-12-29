import { z } from "zod";
import type { ForCaller } from "../src/db/client.ts";
import { type Embedder, EmbeddingError, toVector } from "../src/search/embeddings.ts";
import { embedPolicy, type Policy, replacePolicy } from "../src/search/policy-documents.ts";
import type { FoundBy } from "../src/search/hybrid.ts";
import { type Passage, searchPolicies, searchProducts } from "../src/search/search.ts";
import { DEMO_ORG, setCompany } from "./company.ts";
import { asTenant } from "./embed-company.ts";
import type { SqlClient } from "./migrate.ts";
import { seedCompany } from "./seed.ts";

/**
 * MEASURES RETRIEVAL: a fixed set of questions goes through the same search as
 * search_sales_policy, and two numbers come out.
 *
 * - found: the rule that answers the question was among the three passages;
 * - abstained: nothing came back for a question that no rule answers.
 *
 * One number alone can be cheated. A search that returns everything finds every
 * rule, and one that returns nothing always abstains. Only a good one has both.
 *
 * A third number is about find_products: how many questions with a product code in
 * them found that product. It is why that tool searches by words too (hybrid.ts).
 */

/** The policies of each company, and the ID they are loaded under. No real company has these IDs. */
export const EVAL_COMPANIES = { "company-a": "eval-a", "company-b": "eval-b" } as const;
export type EvalCompany = keyof typeof EVAL_COMPANIES;
export type PolicySets = Record<EvalCompany, Policy[]>;

export const questionSetSchema = z.array(
	z.strictObject({
		company: z.enum(["company-a", "company-b"]),
		question: z.string().min(1),
		expect: z.union([z.strictObject({ document: z.string(), line: z.int().positive() }), z.literal("abstain")]),
	}),
);
export type Question = z.infer<typeof questionSetSchema>[number];

export const productCodesSchema = z.array(z.strictObject({ need: z.string().min(1), expect: z.string().min(1) }));
export type ProductCode = z.infer<typeof productCodesSchema>[number];

export interface EvalSet {
	policies: PolicySets;
	questions: Question[];
	productCodes: ProductCode[];
}

export interface Score {
	found: number;
	abstained: number;
	codes: number;
}

/** The least that is accepted from each model. */
export const baselineSchema = z.record(z.string(), z.strictObject({ found: z.int().nonnegative(), abstained: z.int().nonnegative(), codes: z.int().nonnegative() }));

export interface Answer extends Question {
	right: boolean;
	/** Where the right rule came among the nearest: 1, 2 or 3. Undefined when it didn't, or when no rule is right. */
	rank: number | undefined;
	/** What the search returned: at most three passages, all above the threshold. */
	passages: Passage[];
	/** The three nearest whatever their similarity, to choose the threshold with. */
	nearest: Passage[];
}

export interface CodeAnswer extends ProductCode {
	/** Which search found the product, or undefined when neither did. */
	foundBy: FoundBy | undefined;
}

export interface Measured {
	answers: Answer[];
	codes: CodeAnswer[];
}

const isExpected = ({ expect }: Question, passage: Passage) => expect !== "abstain" && passage.document === expect.document && passage.line === expect.line;

/** Stops when a question expects a rule that isn't in the policies, for example because the file has changed since. */
export function checkQuestions(questions: Question[], policies: PolicySets): void {
	for (const { company, question, expect } of questions) {
		if (expect === "abstain") continue;
		const rules = policies[company].find((p) => p.documentId === expect.document)?.rules;
		if (!rules?.some((rule) => rule.line === expect.line)) throw new Error(`"${question}" expects ${expect.document}, line ${expect.line}, and ${company} has no rule there.`);
	}
}

/**
 * Loads the policies as two companies, with the sample products for the first one,
 * asks every question, and rolls it all back: nothing is left in the database, also
 * not after an error.
 *
 * The questions are asked as the Worker's own role, so row-level security applies as
 * it does for a user. The owner of the database could see past it.
 */
export async function measureRetrieval(client: SqlClient, embedder: Embedder, { policies, questions, productCodes }: EvalSet): Promise<Measured> {
	checkQuestions(questions, policies);
	const descriptions = await rolledBack(client, async () => {
		await setCompany(client, DEMO_ORG);
		const { rows } = await client.query("SELECT description FROM public.products WHERE org_id = $1 AND description IS NOT NULL", [DEMO_ORG]);
		return rows.map((r) => String(r.description));
	});

	// No transaction is open while the model works.
	const companies = Object.entries(EVAL_COMPANIES) as [EvalCompany, string][];
	const [asked, products, ...embedded] = await Promise.all([
		embedOnce(embedder, [...questions.map((q) => q.question), ...productCodes.map((q) => q.need)]),
		embedder.embed(descriptions),
		...companies.map(async ([company, orgId]) => ({ orgId, policies: await Promise.all(policies[company].map((policy) => embedPolicy(embedder, policy))) })),
	]);

	return rolledBack(client, async () => {
		const shop = EVAL_COMPANIES["company-a"];
		// As the owner: the Worker's role may not write products.
		await seedCompany(client, shop);
		await client.query(SAVE_PRODUCTS_SQL, [shop, descriptions, products.map(toVector), embedder.model]);

		// The owner made this role, but may not act as it until it says so. Rolled back too.
		await client.query("GRANT stockroom_connector TO CURRENT_USER WITH SET TRUE");
		await client.query("SET LOCAL ROLE stockroom_connector");
		const forCompany = (orgId: string): ForCaller => async (run) => {
			await setCompany(client, orgId);
			return run(asTenant(client, orgId));
		};
		for (const { orgId, policies } of embedded) {
			await forCompany(orgId)(async (db) => {
				for (const policy of policies) await replacePolicy(db, policy, null);
			});
		}

		const answers: Answer[] = [];
		for (const question of questions) {
			const forTenant = forCompany(EVAL_COMPANIES[question.company]);
			const { passages } = await searchPolicies(forTenant, asked, question.question);
			const { passages: nearest } = await searchPolicies(forTenant, asked, question.question, { least: -1 });
			refuseAnotherCompanysRule(question, nearest, policies);
			const right = question.expect === "abstain" ? passages.length === 0 : passages.some((p) => isExpected(question, p));
			const rank = nearest.findIndex((p) => isExpected(question, p)) + 1 || undefined;
			answers.push({ ...question, right, rank, passages, nearest });
		}

		const codes: CodeAnswer[] = [];
		for (const code of productCodes) {
			const found = await searchProducts(forCompany(shop), asked, code.need);
			codes.push({ ...code, foundBy: found.products.find((p) => p.name === code.expect)?.foundBy });
		}
		return { answers, codes };
	});
}

const SAVE_PRODUCTS_SQL = `
	UPDATE public.products AS p SET description_embedding = e.embedding::vector, description_embedding_model = $4
	  FROM unnest($2::text[], $3::text[]) AS e (description, embedding)
	 WHERE p.org_id = $1 AND p.description = e.description`;

/** Runs `run` in a transaction that is always undone. */
async function rolledBack<T>(client: SqlClient, run: () => Promise<T>): Promise<T> {
	await client.query("BEGIN");
	try {
		return await run();
	} finally {
		await client.query("ROLLBACK");
	}
}

/** Both companies have a "discounts, line 3", so the right line alone doesn't prove that the rule is the company's own. */
function refuseAnotherCompanysRule({ company, question }: Question, passages: Passage[], policies: PolicySets): void {
	for (const { document, line, text } of passages) {
		const own = policies[company].find((p) => p.documentId === document)?.rules.find((rule) => rule.line === line);
		if (own?.content !== text) throw new Error(`"${question}", asked by ${company}, got a rule that isn't its own: ${document}, line ${line}.`);
	}
}

/** Embeds every question in one request, and answers from that afterwards. */
async function embedOnce(embedder: Embedder, texts: string[]): Promise<Embedder> {
	const embeddings = await embedder.embed(texts);
	const known = new Map(texts.map((text, i) => [text, embeddings[i]]));
	return {
		model: embedder.model,
		embed: async (wanted) =>
			wanted.map((text) => {
				const embedding = known.get(text);
				if (!embedding) throw new EmbeddingError("This question wasn't embedded.");
				return embedding;
			}),
	};
}

export function scoreOf({ answers, codes }: Measured): Score {
	const right = answers.filter((a) => a.right);
	const abstained = right.filter((a) => a.expect === "abstain").length;
	return { found: right.length - abstained, abstained, codes: codes.filter((c) => c.foundBy).length };
}

/** What is worse than the baseline, in words. Empty when nothing is. */
export function dropsBelow(least: Score | undefined, score: Score, model: string): string[] {
	// Without this, a model that nobody measured would always pass.
	if (!least) return [`evals/baseline.json has no numbers for ${model}`];
	const names = { found: "found in the top three", abstained: "abstained when it should", codes: "found by product code" } as const;
	return (["found", "abstained", "codes"] as const).filter((key) => score[key] < least[key]).map((key) => `${names[key]} fell to ${score[key]} (the baseline is ${least[key]})`);
}

/**
 * Which thresholds would get every question right: anything above `above`, the
 * best match of a question that no rule answers, up to `upTo`, the poorest match
 * of a rule that does answer. None would when `above` isn't lower than `upTo`.
 */
export function goodThresholds(answers: Answer[]): { above: number; upTo: number } {
	const unanswerable = answers.filter((a) => a.expect === "abstain").map((a) => a.nearest[0]?.similarity ?? -1);
	const answering = answers.filter((a) => a.expect !== "abstain").map((a) => a.nearest.find((p) => isExpected(a, p))?.similarity ?? -1);
	return { above: Math.max(-1, ...unanswerable), upTo: Math.min(1, ...answering) };
}
