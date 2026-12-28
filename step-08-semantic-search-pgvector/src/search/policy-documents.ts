import type { TenantDb } from "../db/client.ts";
import { tenantKey } from "../tenant/names.ts";
import { toVector } from "./embeddings.ts";
import type { PolicyRule } from "./policy-text.ts";

/** A policy, ready to save: every rule has its embedding, all from one model. */
export interface EmbeddedPolicy {
	documentId: string;
	title: string;
	model: string;
	passages: (PolicyRule & { embedding: number[] })[];
}

// $2 document, $3 title, $4 user, $5 lines, $6 texts, $7 embeddings, $8 model.
const INSERT_SQL = `
	WITH document AS (
		INSERT INTO public.policy_documents (org_id, document_id, title, updated_by)
		VALUES ($1, $2, $3, $4)
		RETURNING org_id, document_id
	)
	INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
	SELECT d.org_id, d.document_id, p.line, p.content, p.embedding::vector, $8
	  FROM document d
	 CROSS JOIN unnest($5::int[], $6::text[], $7::text[]) AS p (line, content, embedding)
	 WHERE d.org_id = $1
	RETURNING line`;

/**
 * Saves one policy for the company, in place of the version it had. Run it in a
 * write transaction: then a search sees all of the old version or all of the
 * new one, and a failure leaves the old one as it was.
 *
 * `updatedBy` is the signed-in user, or null for an operator's script.
 */
export async function replacePolicy(db: TenantDb, policy: EmbeddedPolicy, updatedBy: string | null): Promise<void> {
	const { documentId, title, model, passages } = policy;
	// Two people replacing the same document take turns. Without this, the second
	// one would find a row it couldn't see when it started deleting, and fail.
	await db.catalogQuery("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [tenantKey(db, "policy", documentId)]);
	// The old passages go with it (ON DELETE CASCADE).
	await db.companyQuery("DELETE FROM public.policy_documents WHERE org_id = $1 AND document_id = $2", [documentId]);
	const saved = await db.companyQuery(INSERT_SQL, [
		documentId,
		title,
		updatedBy,
		passages.map((p) => p.line),
		passages.map((p) => p.content),
		passages.map((p) => toVector(p.embedding)),
		model,
	]);
	if (saved.length !== passages.length) throw new Error("Not every rule was saved.");
}
