/**
 * SEARCH BY WORDS, beside the search by meaning, and one list from both.
 *
 * A code such as "500mm" or "PO-3103" has no meaning that a model could learn, so
 * a search by meaning misses it. Three questions about sizes showed this
 * (evals/product-codes.json): by meaning alone, find_products answered one of them.
 *
 * Only codes count as words here. With every word, it also answered all three, but
 * it stopped abstaining: "keeping vaccines cold" found the bin "for keeping small
 * items tidy". The policy search has no word search, because its question set
 * didn't show a need for one.
 */

/**
 * The codes in a text, in small letters: words with both a letter and a digit. A
 * number alone is left out, because it is more often a quantity ("for 50 parcels").
 */
export function codesIn(text: string): string[] {
	const words = text.toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? [];
	return [...new Set(words.filter((word) => /\p{L}/u.test(word) && /\p{N}/u.test(word)))];
}

export type FoundBy = "meaning" | "code" | "both";

/**
 * Merges two lists by RECIPROCAL RANK FUSION. The scores can't be compared: a code
 * matches or it doesn't, and a similarity is a number up to 1. So only the places
 * count. Each list gives an item 1 / (60 + its place), and the points are added, so
 * what both lists have comes first. With equal points, the code comes first.
 */
export function mergeRanks<T extends { name: string }>(byCode: T[], byMeaning: T[]): (T & { foundBy: FoundBy })[] {
	const points = (index: number) => 1 / (60 + index + 1);
	const found = new Map<string, { item: T; foundBy: FoundBy; score: number }>();
	for (const [i, item] of byCode.entries()) found.set(item.name, { item, foundBy: "code", score: points(i) });
	for (const [i, item] of byMeaning.entries()) {
		const before = found.get(item.name);
		found.set(item.name, { item, foundBy: before ? "both" : "meaning", score: (before?.score ?? 0) + points(i) });
	}
	return [...found.values()].sort((a, b) => b.score - a.score).map(({ item, foundBy }) => ({ ...item, foundBy }));
}
