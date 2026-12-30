import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * Fetches a Client ID Metadata Document (and any `jwks_uri` it names) for the
 * cimd() plugin.
 *
 * When Claude or ChatGPT connect, they send an HTTPS URL as their `client_id`.
 * Our auth server fetches that URL to learn the client's name and redirect
 * URIs. That makes the URL attacker-controlled input, so the fetch is the
 * classic place for server-side request forgery (SSRF). Better Auth ships a
 * Node-only fetcher (`@better-auth/cimd/node`) that pins DNS; Workers have no
 * DNS or socket API to do that, so this is our Workers version.
 *
 * What it enforces, and why:
 * - HTTPS only, no credentials in the URL, no IP-address hosts. Workers can't
 *   pin DNS, so we refuse IP literals outright instead of classifying them.
 *   Subrequests leave through Cloudflare's network, not a private network next
 *   to the Worker, and this Worker has no VPC or Tunnel bindings, so there is
 *   no internal host for a hostile document URL to reach.
 * - Redirects are refused (301, 302, 303, 307, 308), never followed: a
 *   redirect could send us to a host the URL checks never saw.
 * - 304 Not Modified is let through: cimd() revalidates a cached document with
 *   If-None-Match, and a 304 means "your copy is still good".
 * - A timeout and a size limit, so a slow or huge response can't tie up the
 *   Worker.
 */

/** A metadata document is a small JSON file; 64 KiB is generous. */
export const MAX_METADATA_BYTES = 64 * 1024;

/** How long to wait for the client's server before giving up. */
export const METADATA_FETCH_TIMEOUT_MS = 5_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class MetadataFetchError extends Error {
	override name = "MetadataFetchError";
}

/** True for an IPv4 literal like 10.0.0.1 or any IPv6 literal like [::1]. */
function isIpLiteral(hostname: string): boolean {
	return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");
}

/** Checks the URL before any request leaves the Worker. */
export function assertFetchableMetadataUrl(url: URL): void {
	if (url.protocol !== "https:") {
		throw new MetadataFetchError(`Client metadata must be served over HTTPS: ${url.origin}`);
	}
	if (url.username || url.password) {
		throw new MetadataFetchError("Client metadata URLs must not contain credentials.");
	}
	if (isIpLiteral(url.hostname)) {
		throw new MetadataFetchError("Client metadata URLs must use a host name, not an IP address.");
	}
	if (!isPublicHostName(url.hostname)) {
		throw new MetadataFetchError(`Client metadata must come from a public host, not ${url.hostname}.`);
	}
}

/**
 * Names that only mean something on a private network: single-label hosts
 * ("intranet"), localhost and the reserved local suffixes. cimd() already
 * checks client_id URLs for public hosts; this repeats it at the network edge
 * so the jwks_uri fetches are covered too.
 */
const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".home.arpa", ".lan", ".corp"];

function isPublicHostName(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, "");
	if (!host.includes(".") || host === "localhost") return false;
	return !PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Reads at most `limit` bytes, failing as soon as the body grows past it. */
async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
	const declared = Number(response.headers.get("Content-Length"));
	if (Number.isFinite(declared) && declared > limit) {
		await response.body?.cancel();
		throw new MetadataFetchError(`Client metadata is larger than ${limit} bytes.`);
	}
	if (!response.body) return new Uint8Array();

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel();
			throw new MetadataFetchError(`Client metadata is larger than ${limit} bytes.`);
		}
		chunks.push(value);
	}
	const body = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
	// Build one Request so headers cimd() sets (Accept, If-None-Match) survive.
	const original = new Request(input, init);
	assertFetchableMetadataUrl(new URL(original.url));

	const timeout = AbortSignal.timeout(METADATA_FETCH_TIMEOUT_MS);
	const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

	// redirect: "manual" hands a 3xx back to us instead of following it.
	const response = await fetch(new Request(original, { redirect: "manual", signal }));

	if (REDIRECT_STATUSES.has(response.status)) {
		await response.body?.cancel();
		throw new MetadataFetchError(
			`Client metadata at ${original.url} answered with a redirect (${response.status}); redirects are refused.`,
		);
	}

	// 304 has no body to read: pass it straight back for cimd() to revalidate.
	if (response.status === 304) return response;

	const body = await readCapped(response, MAX_METADATA_BYTES);
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
};
