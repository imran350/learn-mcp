import { z } from "zod";
import { modelInput, type RunModel, WORKERS_AI_MODEL } from "../src/search/embeddings.ts";

/**
 * bge-m3 over Workers AI's REST API, for scripts: they run in Node, which has no
 * AI binding. It is the same model with the same input as the Worker's, so a
 * passage embedded here can be compared with a question embedded there.
 */

const TIMEOUT_MS = 30_000;

const envelopeSchema = z.object({
	success: z.boolean(),
	result: z.unknown().optional(),
	errors: z.array(z.object({ code: z.number().optional(), message: z.string() })).optional(),
});

export function workersAiRest({ accountId, token }: { accountId: string | undefined; token: string | undefined }, send: typeof fetch = fetch): RunModel {
	// Checked here, before any database is opened. Neither value is ever in a message.
	if (!accountId || !/^[0-9a-f]{32}$/.test(accountId)) throw new Error("WORKERS_AI_ACCOUNT_ID must be your 32-character Cloudflare account ID (see .env.embeddings.example).");
	if (!token || /^replace-|\s/.test(token)) throw new Error("WORKERS_AI_API_TOKEN isn't filled in (see .env.embeddings.example).");

	return async (texts) => {
		const response = await send(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${WORKERS_AI_MODEL}`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify(modelInput(texts)),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		const envelope = envelopeSchema.safeParse(await response.json().catch(() => undefined));
		if (response.ok && envelope.data?.success) return envelope.data.result;
		const why = envelope.data?.errors?.map((e) => `${e.message} (${e.code ?? "no code"})`).join("; ") || "no reason given";
		const hint = response.status === 401 || response.status === 403 ? " The token needs the permissions Workers AI Read and Workers AI Edit, on this account." : "";
		throw new Error(`HTTP ${response.status}, ${why}.${hint}`);
	};
}
