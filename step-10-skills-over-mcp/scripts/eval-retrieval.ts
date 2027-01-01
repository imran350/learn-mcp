import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { baselineSchema, dropsBelow, goodThresholds, type Measured, measureRetrieval, productCodesSchema, questionSetSchema, scoreOf } from "../db/measure-retrieval.ts";
import { safeDbError } from "../db/safe-error.ts";
import { chooseEmbedder } from "../src/search/embeddings.ts";
import { LEAST_SIMILARITY } from "../src/search/search.ts";
import { SHARED_BINDING } from "../src/tenant/route.ts";
import { connect, migrateDatabase } from "./db-node.ts";
import { readPolicies } from "./policy-files.ts";
import { tenantDatabase } from "./tenant-databases.ts";
import { workersAiRest } from "./workers-ai-rest.ts";

/**
 * npm run eval:retrieval
 * npm run eval:retrieval -- --embedder test
 * npm run eval:retrieval -- --embedder test --database postgres://postgres@localhost:5432/postgres
 *
 * Asks the questions in evals/retrieval.json and reports how many right rules
 * came back in the top three, and how often the search abstained when it should.
 * Then it asks find_products the questions in evals/product-codes.json. Fails when
 * any number is below the one in evals/baseline.json.
 *
 * The first form measures the real model, on step-10-dev. Run it after a change
 * to the model, the threshold, the policies' wording or how they are split. The
 * test embedder only counts words, so its numbers say that the code still works,
 * not how good the search is.
 *
 * Nothing is saved in either case. --database is what CI uses: an empty Postgres
 * on the same computer, which gets every migration first.
 */

const evals = (file: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, "..", "evals", file), "utf8"));

const { values } = parseArgs({ options: { embedder: { type: "string", default: "workers-ai" }, database: { type: "string" } } });

try {
	const embedder = chooseEmbedder(values.embedder, realModel());
	const set = {
		policies: { "company-a": readPolicies("company-a"), "company-b": readPolicies("company-b") },
		questions: questionSetSchema.parse(evals("retrieval.json")),
		productCodes: productCodesSchema.parse(evals("product-codes.json")),
	};
	report(embedder.model, await onDatabase((client) => measureRetrieval(client, embedder, set)));
} catch (error) {
	console.error(`Stopped: ${safeDbError(error)}`);
	process.exitCode = 1;
}

/** The token is needed only for the real model, so CI has none. */
function realModel() {
	if (values.embedder !== "workers-ai") return () => Promise.reject(new Error("only the test embedder was asked for"));
	return workersAiRest({ accountId: process.env.WORKERS_AI_ACCOUNT_ID, token: process.env.WORKERS_AI_API_TOKEN });
}

async function onDatabase<T>(run: (client: Awaited<ReturnType<typeof connect>>) => Promise<T>): Promise<T> {
	const url = values.database ?? (await tenantDatabase("step-10-dev", SHARED_BINDING)).ownerUrl;
	if (values.database) {
		// It creates roles and tables, so never on a database that somebody uses.
		if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("--database is only for an empty Postgres on this computer.");
		await migrateDatabase(url, () => {});
	}
	const client = await connect(url);
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

function report(model: string, measured: Measured): void {
	const { answers, codes } = measured;
	const at = ({ document, line }: { document: string; line: number }) => `${document}, line ${line}`;
	console.table(
		answers.map(({ company, question, expect, right, rank, nearest }) => ({
			company,
			question,
			expected: expect === "abstain" ? "abstain" : at(expect),
			nearest: nearest[0] ? at(nearest[0]) : "nothing",
			similarity: nearest[0]?.similarity,
			"right rule": rank === undefined ? "" : `number ${rank}`,
			result: right ? "ok" : "MISS",
		})),
	);
	console.table(codes.map(({ need, expect, foundBy }) => ({ need, expected: expect, "found by": foundBy ?? "nothing", result: foundBy ? "ok" : "MISS" })));

	const score = scoreOf(measured);
	const answerable = answers.filter((a) => a.expect !== "abstain").length;
	const { above, upTo } = goodThresholds(answers);
	console.log(`Model: ${model}, threshold ${LEAST_SIMILARITY[model]?.passage}`);
	console.log(`Found in the top three: ${score.found} of ${answerable}`);
	console.log(`Abstained when it should: ${score.abstained} of ${answers.length - answerable}`);
	console.log(above < upTo ? `Every question is right with a threshold above ${above} and up to ${upTo}.` : `No threshold gets every question right: it would have to be above ${above} and at most ${upTo}.`);
	console.log(`Found by product code: ${score.codes} of ${codes.length} (by meaning alone: ${codes.filter((c) => c.foundBy && c.foundBy !== "code").length})`);

	const least = baselineSchema.parse(evals("baseline.json"))[model];
	const drops = dropsBelow(least, score, model);
	if (drops.length > 0) {
		console.error(`FAILED: ${drops.join("; ")}.`);
		process.exitCode = 1;
	} else if (least && (score.found > least.found || score.abstained > least.abstained || score.codes > least.codes)) {
		console.log("Better than the baseline. Raise the numbers in evals/baseline.json, so that this can't be lost again.");
	}
}
