import { parseArgs } from "node:util";
import { type CompanyToEmbed, embedCompanies, type EmbeddedCompany } from "../db/embed-company.ts";
import { safeDbError } from "../db/safe-error.ts";
import { chooseEmbedder, WORKERS_AI_MODEL } from "../src/search/embeddings.ts";
import { companiesOn } from "./auth-db.ts";
import { readPolicies } from "./policy-files.ts";
import { databaseName, inDatabaseOn } from "./tenant-databases.ts";
import { workersAiRest } from "./workers-ai-rest.ts";

/**
 * npm run embed -- --show
 * npm run embed -- --branch step-09-dev --company-a <companyId> --company-b <companyId>
 *
 * The first form prints the passages that the files in policies/ split into. It
 * embeds nothing, and needs no token and no database.
 *
 * The second embeds policies/company-a for one company and policies/company-b for
 * the other, with the descriptions of the products each one has, and saves them in
 * that company's own database. Run `npm run db:seed` first, or it has no products.
 * You can also give only one of the two companies.
 *
 * It always uses the real model, never the test embedder: the server's questions
 * are embedded by the real one, and the two can't be compared.
 */

const SETS = ["company-a", "company-b"] as const;

const { values } = parseArgs({
	options: { show: { type: "boolean" }, branch: { type: "string" }, "company-a": { type: "string" }, "company-b": { type: "string" } },
});

if (values.show) {
	for (const set of SETS) {
		for (const { documentId, title, rules } of readPolicies(set)) {
			console.log(`\n${set}, ${documentId} ("${title}"): ${rules.length} passages`);
			for (const { line, content } of rules) console.log(`  line ${line}: ${content}`);
		}
	}
} else {
	const saved: EmbeddedCompany[] = [];
	try {
		const companies: CompanyToEmbed[] = SETS.flatMap((set) => {
			const orgId = values[set];
			return orgId ? [{ orgId, policies: readPolicies(set) }] : [];
		});
		if (companies.length === 0) throw new Error("Say which company gets which policies, for example: -- --branch step-09-dev --company-a <companyId> --company-b <companyId>");
		const embedder = chooseEmbedder("workers-ai", workersAiRest({ accountId: process.env.WORKERS_AI_ACCOUNT_ID, token: process.env.WORKERS_AI_API_TOKEN }));
		await embedCompanies(inDatabaseOn(values.branch), companiesOn(values.branch), embedder, companies, (company) => saved.push(company));
	} catch (error) {
		console.error(`Stopped: ${safeDbError(error)}`);
		process.exitCode = 1;
	}
	console.log(saved.length === 0 ? "Nothing was saved." : `Saved on branch "${values.branch}", with embeddings from ${WORKERS_AI_MODEL}:`);
	if (saved.length > 0) console.table(saved.map(({ binding, ...company }) => ({ ...company, database: databaseName(values.branch, binding) })));
}
