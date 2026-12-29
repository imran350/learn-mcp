import { describe, expect, it } from "vitest";
import type { ForCaller, TenantDb } from "../../src/db/client.ts";
import { chooseEmbedder, DIMENSIONS, type Embedder, EmbeddingError, TEST_MODEL, WORKERS_AI_MODEL } from "../../src/search/embeddings.ts";
import { searchPolicies, searchProducts } from "../../src/search/search.ts";

// The rules around a search, with no database and no model: what counts as near
// enough, and what must be an error instead of "nothing found".

const real = chooseEmbedder("workers-ai", async () => ({ data: [new Array<number>(DIMENSIONS).fill(0.03)] }));

/** A database that answers every query about models with `models`, and every search with rows of these similarities. */
function database(models: Record<string, unknown>[], similarities: number[] = []) {
	const queries: { sql: string; params: unknown[] }[] = [];
	const db = {
		orgId: "org-unit",
		companyQuery: async (sql: string, params: unknown[] = []) => {
			queries.push({ sql, params });
			return sql.includes("<=>") ? similarities.map((similarity) => ({ similarity })) : models;
		},
		catalogQuery: async () => [],
	} as unknown as TenantDb;
	const forTenant: ForCaller = (run) => run(db);
	return { queries, forTenant };
}

describe("what counts as near enough", () => {
	it("for a rule, with bge-m3: 0.57 or more", async () => {
		const { forTenant } = database([{ model: WORKERS_AI_MODEL }], [0.7123456, 0.57, 0.5699]);
		expect(await searchPolicies(forTenant, real, "?")).toEqual({ passages: [{ similarity: 0.712 }, { similarity: 0.57 }], anyPolicies: true });
	});

	it("for a product, with bge-m3: 0.6 or more", async () => {
		const { forTenant } = database([{ model: WORKERS_AI_MODEL, products: 9 }, { model: null, products: 2 }], [0.6, 0.5999]);
		expect(await searchProducts(forTenant, real, "?")).toEqual({ products: [{ similarity: 0.6, foundBy: "meaning" }], searched: 9, notSearched: 2 });
	});

	it("is unknown for a model nobody has measured, so it refuses to search with it", async () => {
		const embedder: Embedder = { model: "some-new-model", embed: () => Promise.reject(new Error("It must not be asked.")) };
		await expect(searchPolicies(database([]).forTenant, embedder, "?")).rejects.toThrow(EmbeddingError);
	});
});

describe("a search", () => {
	it("asks for the embedding before it opens the database, and stops there when that fails", async () => {
		const failing = chooseEmbedder("workers-ai", () => Promise.reject(new Error("no answer")));
		const forTenant: ForCaller = () => Promise.reject(new Error("The database was opened."));
		await expect(searchPolicies(forTenant, failing, "?")).rejects.toThrow(EmbeddingError);
		await expect(searchProducts(forTenant, failing, "?")).rejects.toThrow(EmbeddingError);
	});

	it("is an error when even one text was embedded by another model", async () => {
		const mixed = () => database([{ model: WORKERS_AI_MODEL }, { model: TEST_MODEL }], [0.9]).forTenant;
		await expect(searchPolicies(mixed(), real, "?")).rejects.toThrow(EmbeddingError);
		await expect(searchProducts(mixed(), real, "?")).rejects.toThrow(EmbeddingError);
	});

	it("filters every query on the company and its search on the model, and never puts the question in the SQL", async () => {
		const { queries, forTenant } = database([{ model: WORKERS_AI_MODEL }]);
		await searchPolicies(forTenant, real, "a secret question");
		await searchProducts(forTenant, real, "a secret need");
		// Only a need with a code in it is also searched by words.
		expect(queries).toHaveLength(4);
		await searchProducts(forTenant, real, "a secret 5L need");
		expect(queries).toHaveLength(7);
		const byCode = queries.filter((q) => q.params.some(Array.isArray));
		expect(byCode.map((q) => q.params[1])).toEqual([["5l"]]);
		for (const { sql, params } of queries) {
			expect(sql).toMatch(/org_id = \$1/);
			expect(JSON.stringify([sql, params])).not.toContain("secret");
		}
		for (const { params } of queries.filter((q) => q.sql.includes("<=>") && !byCode.includes(q))) expect(params).toEqual([expect.stringMatching(/^\[0\.03,/), WORKERS_AI_MODEL]);
	});
});
