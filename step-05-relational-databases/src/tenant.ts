/**
 * Tenant-scoped names. Every KV key (and later every cache entry, Durable
 * Object name and log field) starts with the company, built here and nowhere
 * else, so no code path can forget the company or build the prefix slightly
 * differently.
 *
 * The IDs always come from the verified Caller (token + D1), never from tool
 * input.
 */

export interface Owner {
	orgId: string;
	userId: string;
}

// Better Auth IDs are letters, digits, `_` and `-`. Refusing anything else
// (a `:` above all) means one ID can never be crafted to reach into another
// company's or user's key space.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function assertId(kind: string, value: string): void {
	if (!ID_PATTERN.test(value)) throw new Error(`Refusing to build a key from an unexpected ${kind}.`);
}

/** `org:<orgId>:`, the start of everything that belongs to one company. */
export function orgPrefix(orgId: string): string {
	assertId("company ID", orgId);
	return `org:${orgId}:`;
}

/** `org:<orgId>:user:<userId>:`, the start of everything one user owns in one company. */
export function userPrefix(owner: Owner): string {
	assertId("user ID", owner.userId);
	return `${orgPrefix(owner.orgId)}user:${owner.userId}:`;
}
