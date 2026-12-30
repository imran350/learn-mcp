import { z } from "zod";

/**
 * EMBEDDINGS: turning a text into 1,024 numbers that stand for its meaning.
 *
 * The question and the passages must go through the SAME model. Each model
 * learned its own map of meaning, so number 7 of one model has nothing to do
 * with number 7 of another. Comparing two models still gives a distance, with no
 * error: just a wrong one. So every embedder has a name, it is saved beside each
 * embedding, and a search uses only embeddings made by its own model.
 *
 * Nothing here imports the Workers runtime: the server, `npm run embed` (Node)
 * and the tests all use this file, so none can check less than the others.
 */

/** What bge-m3 gives, and the size of the vector(1024) columns (0012). */
export const DIMENSIONS = 1024;
export const WORKERS_AI_MODEL = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-word-hash";

/** How many texts go to the model in one request. */
const BATCH_SIZE = 50;

/** The model couldn't be asked, or its answer can't be used. Never means "nothing was found". */
export class EmbeddingError extends Error {
	override name = "EmbeddingError";
}

export interface Embedder {
	/** Saved beside every embedding it makes. */
	readonly model: string;
	/** One embedding per text, in the same order. Throws an EmbeddingError unless every one is usable. */
	embed(texts: string[]): Promise<number[][]>;
}

/** Sends one batch to bge-m3 and gives its answer unchecked. The Worker uses its AI binding for this, the script the REST API. */
export type RunModel = (texts: string[]) => Promise<unknown>;

/** What is sent to bge-m3. A text that is too long is an error: cut short, its embedding would stand for only half a rule. */
export const modelInput = (texts: string[]) => ({ text: texts, truncate_inputs: false });

/** The embedder an EMBEDDER variable names. There is no default: a wrong name must not quietly pick one. */
export function chooseEmbedder(name: string | undefined, runModel: RunModel): Embedder {
	if (name === "workers-ai") return checkedEmbedder(WORKERS_AI_MODEL, runModel);
	if (name === "test") return checkedEmbedder(TEST_MODEL, async (texts) => ({ data: texts.map(wordEmbedding) }));
	throw new EmbeddingError('EMBEDDER must be "workers-ai" or "test".');
}

function checkedEmbedder(model: string, runModel: RunModel): Embedder {
	return {
		model,
		async embed(texts) {
			if (texts.some((text) => text.trim() === "")) throw new EmbeddingError("An empty text has no meaning to embed.");
			const embeddings: number[][] = [];
			for (let start = 0; start < texts.length; start += BATCH_SIZE) {
				const batch = texts.slice(start, start + BATCH_SIZE);
				let answer: unknown;
				try {
					answer = await runModel(batch);
				} catch (error) {
					throw new EmbeddingError(`${model} didn't answer: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
				}
				embeddings.push(...checkAnswer(model, answer, batch.length));
			}
			return embeddings;
		},
	};
}

// z.number() also refuses NaN and Infinity.
const answerSchema = z.object({ data: z.array(z.array(z.number())) });

/** The embeddings in a model's answer, or an error that says what is wrong. The texts are never in it. */
function checkAnswer(model: string, answer: unknown, expected: number): number[][] {
	const parsed = answerSchema.safeParse(answer);
	if (!parsed.success) throw new EmbeddingError(`${model} gave an answer with no usable list of embeddings.`);
	const { data } = parsed.data;
	if (data.length !== expected) throw new EmbeddingError(`${model} gave ${data.length} embeddings for ${expected} texts.`);
	for (const [i, embedding] of data.entries()) {
		const which = `Embedding ${i + 1} of ${data.length} from ${model}`;
		if (embedding.length !== DIMENSIONS) throw new EmbeddingError(`${which} has ${embedding.length} numbers, not ${DIMENSIONS}.`);
		// It points nowhere, so it has no distance to anything.
		if (embedding.every((n) => n === 0)) throw new EmbeddingError(`${which} is all zeros.`);
	}
	return data;
}

/** As pgvector reads one: "[0.1,0.2,...]". */
export const toVector = (embedding: number[]): string => JSON.stringify(embedding);

// THE TEST EMBEDDER. It needs no network, costs nothing and gives the same
// answer every time. It only counts words, so "discount" is near "discounts" but
// not near "money off". That is enough to test the code around a search, and says
// nothing about how well the real model finds things.

// Words that nearly every rule has. Counting them would make all rules look alike.
const COMMON = new Set("a an and any are as at be by can do does for from get gets how i if in is it its my of on or our s t that the their them to up us we what when who will with you your".split(" "));

function wordEmbedding(text: string): number[] {
	const all: string[] = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [text];
	const telling = all.filter((word) => !COMMON.has(word));
	const embedding = new Array<number>(DIMENSIONS).fill(0);
	for (const word of telling.length > 0 ? telling : all) {
		// "discounts" and "discount" count as one word.
		const position = hash(word.length > 3 ? word.replace(/s$/, "") : word) % DIMENSIONS;
		embedding[position] = (embedding[position] ?? 0) + 1;
	}
	// Real embeddings have length 1 too.
	const length = Math.hypot(...embedding);
	return embedding.map((n) => n / length);
}

/** FNV-1a: the same whole number for the same word, on every computer. */
function hash(word: string): number {
	let h = 0x811c9dc5;
	for (const byte of new TextEncoder().encode(word)) h = Math.imul(h ^ byte, 0x01000193);
	return h >>> 0;
}
