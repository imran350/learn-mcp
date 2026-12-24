import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEMO_ORG, setCompany } from "../db/company.ts";
import { connect, migratableBranch, neonFromEnv } from "./db-node.ts";

/**
 * npm run db:explore -- --branch step-06-dev --file db/queries/flat-sales-anomalies.sql
 *
 * Runs the queries in a .sql file against a Neon branch and prints each
 * result, for learning and demos. Each query starts with a line
 *
 *   -- @query <a title>
 *
 * and may span several lines. Everything runs inside ONE transaction that is
 * always rolled back at the end, so a demo UPDATE, INSERT or DELETE shows its
 * effect to the queries after it and then disappears: the branch is never
 * changed. A query that fails (an expected error, say) is reported and undone
 * on its own with a savepoint, and the rest still run. The company is set to
 * the demo company, whose sample data these queries are about.
 *
 * It refuses the production branch, like every db script here.
 */

const { values } = parseArgs({ options: { branch: { type: "string" }, file: { type: "string" } } });
if (!values.file) throw new Error("Say which file, for example: -- --file db/queries/flat-sales-anomalies.sql");

interface Query {
	title: string;
	sql: string;
}

function parseQueries(text: string): Query[] {
	const queries: Query[] = [];
	for (const line of text.split(/\r?\n/)) {
		const title = /^--\s*@query\s+(.*)$/.exec(line)?.[1];
		if (title !== undefined) queries.push({ title, sql: "" });
		else if (queries.length > 0 && !line.trimStart().startsWith("--")) queries.at(-1)!.sql += `${line}\n`;
	}
	return queries.map((q) => ({ ...q, sql: q.sql.trim().replace(/;$/, "") })).filter((q) => q.sql);
}

const queries = parseQueries(readFileSync(values.file, "utf8"));
const api = neonFromEnv();
const branch = await migratableBranch(api, values.branch);
const client = await connect(await api.ownerConnectionString(branch.id));

console.log(`Branch "${branch.name}": ${queries.length} queries, all rolled back at the end.\n`);
try {
	await client.query("BEGIN");
	await setCompany(client, DEMO_ORG);
	for (const [i, q] of queries.entries()) {
		console.log(`── ${i + 1}. ${q.title}`);
		console.log(q.sql.replace(/^/gm, "   "));
		await client.query("SAVEPOINT q");
		try {
			const result = await client.query(q.sql);
			if (result.command === "SELECT") console.table(result.rows);
			else console.log(`   → ${result.command}: ${result.rowCount} row(s) (inside the transaction only)`);
			await client.query("RELEASE SAVEPOINT q");
		} catch (error) {
			console.log(`   → ERROR: ${error instanceof Error ? error.message : String(error)}`);
			await client.query("ROLLBACK TO SAVEPOINT q");
		}
		console.log("");
	}
} finally {
	await client.query("ROLLBACK");
	await client.end();
	console.log("Rolled back: the branch is exactly as it was.");
}
