import type { TenantDb } from "../src/db/client.ts";
import { type Embedder, toVector } from "../src/search/embeddings.ts";
import { replacePolicy } from "../src/search/policy-documents.ts";
import type { PolicyRule } from "../src/search/policy-text.ts";
import { bindingFor, type DatabaseBinding, SHARED_BINDING } from "../src/tenant/route.ts";
import { DEMO_ORG, setCompany } from "./company.ts";
import type { SqlClient } from "./migrate.ts";
import { type FindCompany, requireCompany } from "./real-company.ts";
import { companyRoute, type InDatabase } from "./tenant-route.ts";

/**
 * Embeds a company's policies and its product descriptions, and saves them in
 * the company's OWN database, found through the tenants table as the server does.
 *
 * In this order: check every company, embed everything, then write. So a wrong
 * ID or a failing model stops it before anything has changed. Each company is
 * one transaction, and running it again replaces what it saved before.
 */

export interface Policy {
	documentId: string;
	title: string;
	rules: PolicyRule[];
}

export interface CompanyToEmbed {
	orgId: string;
	policies: Policy[];
}

export interface EmbeddedCompany {
	orgId: string;
	name: string;
	binding: DatabaseBinding;
	documents: number;
	passages: number;
	products: number;
}

/** The TenantDb a tool gets, for an operator's script, so both save policies with the same code. */
function asTenant(client: SqlClient, orgId: string): TenantDb {
	const query = async <Row>(sql: string, params: unknown[]) => (await client.query(sql, params)).rows as Row[];
	return {
		orgId,
		catalogQuery: (sql, params = []) => query(sql, params),
		companyQuery: (sql, params = []) => query(sql, [orgId, ...params]),
	};
}

/** Stops when an admin has saved one of these documents through the server: theirs is newer than the file. */
async function refuseAdminsVersion(db: TenantDb, documentIds: string[]): Promise<void> {
	const [row] = await db.companyQuery<{ ids: string | null }>(
		"SELECT string_agg(document_id, ', ' ORDER BY document_id) AS ids FROM public.policy_documents WHERE org_id = $1 AND document_id = ANY ($2) AND updated_by IS NOT NULL",
		[documentIds],
	);
	if (row?.ids) throw new Error(`An admin of ${db.orgId} has saved their own version of: ${row.ids}. This would replace it, so nothing was changed.`);
}

const PRODUCTS_SQL = "SELECT product_id AS id, description FROM public.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id";

// Only where the description is still the text that was embedded. $5 is the model.
const SAVE_PRODUCTS_SQL = `
	UPDATE public.products AS p
	   SET description_embedding = e.embedding::vector, description_embedding_model = $5
	  FROM unnest($2::bigint[], $3::text[], $4::text[]) AS e (product_id, description, embedding)
	 WHERE p.org_id = $1 AND p.product_id = e.product_id AND p.description = e.description
	RETURNING p.product_id`;

/** `onSaved` hears of each company once it is saved: the ones before an error stay saved. */
export async function embedCompanies(
	inDatabase: InDatabase,
	find: FindCompany,
	embedder: Embedder,
	companies: CompanyToEmbed[],
	onSaved: (company: EmbeddedCompany) => void,
): Promise<void> {
	if (new Set(companies.map((c) => c.orgId)).size !== companies.length) throw new Error("Two sets of policies can't go to the same company.");
	const names: string[] = [];
	for (const { orgId } of companies) {
		if (orgId === DEMO_ORG) throw new Error("The demo company is sample data that nobody signs in to, so it needs no policies.");
		names.push((await requireCompany(find, orgId)).name);
	}

	const found = [];
	for (const [i, { orgId, policies }] of companies.entries()) {
		const binding = bindingFor(await inDatabase(SHARED_BINDING, (shared) => companyRoute(shared, orgId)));
		const products = await inDatabase(binding, async (client) => {
			await setCompany(client, orgId);
			const db = asTenant(client, orgId);
			await refuseAdminsVersion(db, policies.map((p) => p.documentId));
			return db.companyQuery<{ id: string; description: string }>(PRODUCTS_SQL);
		});
		found.push({ orgId, name: names[i] ?? orgId, policies, binding, products });
	}

	// No database is open while the model works.
	const ready = [];
	for (const company of found) {
		const policies = [];
		for (const { documentId, title, rules } of company.policies) {
			const embeddings = await embedder.embed(rules.map((r) => r.content));
			policies.push({
				documentId,
				title,
				model: embedder.model,
				passages: rules.map((rule, i) => ({ ...rule, embedding: embeddings[i] ?? [] })),
			});
		}
		ready.push({ ...company, policies, productEmbeddings: await embedder.embed(company.products.map((p) => p.description)) });
	}

	for (const { orgId, name, binding, policies, products, productEmbeddings } of ready) {
		await inDatabase(binding, async (client) => {
			await setCompany(client, orgId);
			const db = asTenant(client, orgId);
			// Again, in the transaction that writes: an admin may have saved one meanwhile.
			await refuseAdminsVersion(db, policies.map((p) => p.documentId));
			for (const policy of policies) await replacePolicy(db, policy, null);
			const saved = await db.companyQuery(SAVE_PRODUCTS_SQL, [
				products.map((p) => p.id),
				products.map((p) => p.description),
				productEmbeddings.map(toVector),
				embedder.model,
			]);
			if (saved.length !== products.length) throw new Error(`A product of ${orgId} changed while its description was being embedded. Run this again.`);
		});
		onSaved({
			orgId,
			name,
			binding,
			documents: policies.length,
			passages: policies.reduce((sum, p) => sum + p.passages.length, 0),
			products: products.length,
		});
	}
}
