import type { ForCaller } from "../db/client.ts";
import { type Embedder, EmbeddingError, TEST_MODEL, toVector, WORKERS_AI_MODEL } from "./embeddings.ts";
import { codesIn, type FoundBy, mergeRanks } from "./hybrid.ts";

/**
 * SEARCH BY MEANING in one company's own policies and products.
 *
 * "Nearest" always finds something: ask about parking and the nearest rule may
 * be the one about delivery. So whatever is not similar enough is left out, and
 * when nothing is left the search abstains instead of offering a poor match.
 *
 * Three outcomes, never mixed up:
 * - something similar enough was found;
 * - nothing was: the policies or products really don't have it;
 * - the search itself failed: an error, because "not covered" would be a lie.
 */

const MOST_PASSAGES = 3;
const MOST_PRODUCTS = 5;

/**
 * The least similarity that counts as an answer, from 0 (unrelated) to 1 (the
 * same). Each model has its own scale, so each has its own numbers. bge-m3's
 * come from real questions on the sample data (December 2026).
 *
 * Rules that answered a question scored 0.58 or more, and the best match of a
 * question that no rule answers 0.551. The first threshold was 0.55, and the
 * question set (evals/retrieval.json) showed that it was just too low.
 * `npm run eval:retrieval` measures it again.
 *
 * Products that fitted a need scored 0.61 or more, and the others 0.58 or less,
 * except pens for "coffee for the office" (0.62). So a person or the model
 * still has to read what was found.
 */
export const LEAST_SIMILARITY: Record<string, { passage: number; product: number } | undefined> = {
	[WORKERS_AI_MODEL]: { passage: 0.57, product: 0.6 },
	[TEST_MODEL]: { passage: 0.2, product: 0.3 },
};

export interface Passage extends Record<string, unknown> {
	/** The document's ID, such as "discounts", and the line the rule is on: together, the citation. */
	document: string;
	title: string;
	line: number;
	text: string;
	similarity: number;
}

export interface PolicySearch {
	/** At most three, nearest first. Empty means that nothing was similar enough. */
	passages: Passage[];
	/** False when the company hasn't saved any policies, which is another reason to find nothing. */
	anyPolicies: boolean;
}

interface ListedProduct extends Record<string, unknown> {
	name: string;
	category: string;
	/** Null for a product that has none. Only its code can find it. */
	description: string | null;
	listPrice: number;
	/** Null when only a code found it: then it isn't about meaning. */
	similarity: number | null;
}

export interface FoundProduct extends ListedProduct {
	foundBy: FoundBy;
}

export interface ProductSearch {
	/** At most five, the best match first. */
	products: FoundProduct[];
	/** How many products have an embedded description, and how many don't, so that a search by meaning can't find them. */
	searched: number;
	notSearched: number;
}

const POLICY_MODELS_SQL = "SELECT DISTINCT embedding_model AS model FROM public.policy_passages WHERE org_id = $1";

// $1 the company, $2 the question's embedding, $3 its model. <=> is the cosine
// distance: 0 for the same direction. Sorted by nothing else, because the index (0013)
// can give rows only in exactly this order.
const PASSAGES_SQL = `
	SELECT p.document_id AS document, d.title, p.line, p.content AS text, 1 - (p.embedding <=> $2::vector) AS similarity
	  FROM public.policy_passages p
	  JOIN public.policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
	 WHERE p.org_id = $1 AND p.embedding_model = $3
	 ORDER BY p.embedding <=> $2::vector
	 LIMIT ${MOST_PASSAGES}`;

// Products with no embedding are counted under a null model.
const PRODUCT_MODELS_SQL = "SELECT description_embedding_model AS model, count(*)::int AS products FROM public.products WHERE org_id = $1 GROUP BY 1";

const PRODUCTS_SQL = `
	SELECT p.name, c.name AS category, p.description, p.list_price::float8 AS "listPrice", 1 - (p.description_embedding <=> $2::vector) AS similarity
	  FROM public.products p
	  JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
	 WHERE p.org_id = $1 AND p.description_embedding_model = $3
	 ORDER BY p.description_embedding <=> $2::vector
	 LIMIT ${MOST_PRODUCTS}`;

// $3 the codes. A product matches when its name or description has one of them as a
// whole word, so "5l" doesn't find "25L". When many do, the ones nearest in meaning
// come first. This reads all of the company's products, which is fine for thousands.
const CODES_SQL = `
	SELECT p.name, c.name AS category, p.description, p.list_price::float8 AS "listPrice", NULL AS similarity
	  FROM public.products p
	  JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
	 WHERE p.org_id = $1 AND regexp_split_to_array(lower(concat_ws(' ', p.name, p.description)), '[^[:alnum:]-]+') && $3::text[]
	 ORDER BY p.description_embedding <=> $2::vector, p.name
	 LIMIT ${MOST_PRODUCTS}`;

// For the day Postgres uses the vector index (0013). It holds every company's passages
// and knows nothing of companies: it gives its 40 nearest, and only then are the other
// companies' taken out. When a bigger company's rules fill those 40, the search would
// abstain, though the company does have a rule. So:
// - iterative_scan: ask the index for more until three are left, nearest first, or
//   until its memory limit;
// - ef_search: look at 200, not 40. Of the true top three, 40 found 69 of 72 in a
//   company with 10,000 rules, and 200 found them all.
// For this transaction only, like the company.
const INDEX_SETTINGS_SQL = "SELECT set_config('hnsw.iterative_scan', 'strict_order', true), set_config('hnsw.ef_search', '200', true)";

/**
 * The company's own rules nearest to the question. `forTenant` decides whose: the
 * question can't. Only the evaluation gives `least`, to see what is below the
 * threshold too.
 */
export async function searchPolicies(forTenant: ForCaller, embedder: Embedder, question: string, { least }: { least?: number } = {}): Promise<PolicySearch> {
	const { vector, least: measured } = await embedQuestion(embedder, question);
	return forTenant(async (db) => {
		const models = await db.companyQuery<{ model: string }>(POLICY_MODELS_SQL);
		sameModelOnly(embedder, models);
		await db.catalogQuery(INDEX_SETTINGS_SQL);
		const nearest = await db.companyQuery<Passage>(PASSAGES_SQL, [vector, embedder.model]);
		return { passages: similarEnough(nearest, least ?? measured.passage), anyPolicies: models.length > 0 };
	});
}

/** The company's own products that fit a need: by the meaning of their description, and by a code or size in the need. */
export async function searchProducts(forTenant: ForCaller, embedder: Embedder, need: string): Promise<ProductSearch> {
	const { vector, least } = await embedQuestion(embedder, need);
	return forTenant(async (db) => {
		const counts = await db.companyQuery<{ model: string | null; products: number }>(PRODUCT_MODELS_SQL);
		sameModelOnly(embedder, counts);
		const nearest = await db.companyQuery<ListedProduct & { similarity: number }>(PRODUCTS_SQL, [vector, embedder.model]);
		const codes = codesIn(need);
		const withCode = codes.length > 0 ? await db.companyQuery<ListedProduct>(CODES_SQL, [vector, codes]) : [];
		const products = mergeRanks<ListedProduct>(withCode, similarEnough(nearest, least.product)).slice(0, MOST_PRODUCTS);
		const count = (model: string | null) => counts.find((c) => c.model === model)?.products ?? 0;
		return { products, searched: count(embedder.model), notSearched: count(null) };
	});
}

/** Done before the transaction opens: waiting for the model inside it would hold a connection that other calls need. */
async function embedQuestion(embedder: Embedder, text: string) {
	const least = LEAST_SIMILARITY[embedder.model];
	if (!least) throw new EmbeddingError(`Nobody has measured which similarity counts as an answer for ${embedder.model}.`);
	const [embedding] = await embedder.embed([text]);
	if (!embedding) throw new EmbeddingError(`${embedder.model} gave no embedding.`);
	return { vector: toVector(embedding), least };
}

/** Texts embedded by another model can't be compared with this question. Leaving them out would look like "not covered". */
function sameModelOnly(embedder: Embedder, found: { model: string | null }[]): void {
	const other = found.find(({ model }) => model !== null && model !== embedder.model);
	if (other) throw new EmbeddingError(`Some texts were embedded with ${other.model}, but questions use ${embedder.model}. Embed them again.`);
}

const similarEnough = <T extends { similarity: number }>(nearest: T[], least: number): T[] =>
	nearest.filter(({ similarity }) => similarity >= least).map((found) => ({ ...found, similarity: Math.round(found.similarity * 1000) / 1000 }));
