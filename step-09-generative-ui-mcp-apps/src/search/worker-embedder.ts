import { env } from "cloudflare:workers";
import { chooseEmbedder, type Embedder, modelInput, WORKERS_AI_MODEL } from "./embeddings.ts";

// A person is waiting for the answer. Slower than this, an error serves them better.
const MODEL_TIMEOUT_MS = 10_000;

/**
 * The server's embedder: bge-m3 through the AI binding, or the test embedder
 * when EMBEDDER says so (cloudflare.config.ts sets it, and only tests get "test").
 *
 * Embed BEFORE opening a database transaction. Waiting for the model inside one
 * would hold a pooled connection that other companies' calls need.
 */
export const workerEmbedder = (): Embedder =>
	chooseEmbedder(env.EMBEDDER, (texts) => env.AI.run(WORKERS_AI_MODEL, modelInput(texts), { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) }));
