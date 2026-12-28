import { env, withEnv } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { asOwner } from "./companies.ts";
import { callingDirectly, callTool, type Connection, connectNewUser } from "./helpers.ts";
import { logOf } from "./logs.ts";

// Company settings: Neon has the real ones, Workers KV a copy. The enterprise
// database's side is in test/tenant-routing.test.ts, and who may change them is
// in test/members.test.ts.

const SLOW = { timeout: 60_000 };

let a: Connection;
let b: Connection;

beforeAll(async () => {
	a = await connectNewUser();
	b = await connectNewUser();
}, 60_000);

afterEach(() => vi.restoreAllMocks());

const read = async (who: Connection) => (await callTool(who.token, "get_company_settings", {})).structuredContent;
const update = (who: Connection, change: Record<string, unknown>) => callTool(who.token, "update_company_settings", change);
const keyOf = (who: Connection) => `org:${who.orgId}:settings`;
const cachedFor = (who: Connection) => env.SETTINGS_CACHE.get(keyOf(who), "json");

describe("company settings", () => {
	it("start with defaults that guess nothing, then change one at a time", SLOW, async () => {
		const me = await connectNewUser();
		expect(await read(me)).toEqual({ currency: null, fiscalYearStartMonth: 1, monthlySalesThreshold: null });

		await update(me, { currency: " pkr " });
		expect(await read(me)).toEqual({ currency: "PKR", fiscalYearStartMonth: 1, monthlySalesThreshold: null });
		await update(me, { fiscalYearStartMonth: 7, monthlySalesThreshold: 250_000.5 });
		expect(await read(me)).toEqual({ currency: "PKR", fiscalYearStartMonth: 7, monthlySalesThreshold: 250_000.5 });
		// Leaving the threshold out keeps it. Null removes it.
		await update(me, { currency: "USD" });
		expect(await read(me)).toEqual({ currency: "USD", fiscalYearStartMonth: 7, monthlySalesThreshold: 250_000.5 });
		await update(me, { monthlySalesThreshold: null });
		expect(await read(me)).toEqual({ currency: "USD", fiscalYearStartMonth: 7, monthlySalesThreshold: null });
	});

	it("refuse a value that makes no sense, and an update that changes nothing", SLOW, async () => {
		await update(a, { currency: "PKR" });
		for (const bad of [{}, { currency: "ZZZ" }, { currency: "rupees" }, { fiscalYearStartMonth: 13 }, { fiscalYearStartMonth: 1.5 }, { monthlySalesThreshold: 0 }, { monthlySalesThreshold: 1.001 }]) {
			expect((await update(a, bad)).isError, JSON.stringify(bad)).toBe(true);
		}
		expect(await read(a)).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 1, monthlySalesThreshold: null });
	});
});

describe("the settings cache", () => {
	it("holds each company's copy under that company's key, and an update clears only its own", SLOW, async () => {
		await update(a, { currency: "PKR" });
		await update(b, { currency: "EUR" });
		expect(await cachedFor(a)).toBeNull();
		await read(a);
		await read(b);
		expect(await cachedFor(a)).toMatchObject({ currency: "PKR" });
		expect(await cachedFor(b)).toMatchObject({ currency: "EUR" });

		await update(a, { currency: "USD" });
		expect(await cachedFor(a)).toBeNull();
		expect(await cachedFor(b)).toMatchObject({ currency: "EUR" });
		expect(await read(a)).toMatchObject({ currency: "USD" });

		const { keys } = await env.SETTINGS_CACHE.list();
		expect(keys.filter(({ name }) => !/^org:[A-Za-z0-9_-]+:settings$/.test(name))).toEqual([]);
	});

	it("is really used, and one company's copy is never another's", SLOW, async () => {
		await env.SETTINGS_CACHE.put(keyOf(b), JSON.stringify({ currency: "JPY", fiscalYearStartMonth: 4, monthlySalesThreshold: 1 }));
		expect(await read(b)).toMatchObject({ currency: "JPY" });
		expect(await read(a)).not.toMatchObject({ currency: "JPY" });
		await env.SETTINGS_CACHE.delete(keyOf(b));
	});

	it("is ignored when its copy isn't valid", SLOW, async () => {
		await update(a, { currency: "PKR" });
		await env.SETTINGS_CACHE.put(keyOf(a), JSON.stringify({ currency: "PKR; DROP", fiscalYearStartMonth: 99 }));
		expect(await read(a)).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 1 });
	});

	it("can fail without stopping a read or losing an update", SLOW, async () => {
		const broken = async () => {
			throw new Error("secret-cache-detail");
		};
		const withoutCache = <T>(run: () => Promise<T>) =>
			withEnv({ ...env, SETTINGS_CACHE: { get: broken, put: broken, delete: broken } }, () => callingDirectly(run)) as Promise<T>;

		const { raw } = await logOf(async () => {
			await withoutCache(async () => {
				const saved = await update(a, { currency: "CHF" });
				expect(saved.isError).toBeUndefined();
				expect(saved.content[0]?.text).toContain("may still show for a few minutes");
				expect(await read(a)).toMatchObject({ currency: "CHF" });
			});
		});
		expect(raw).toContain("Settings cache failed");
		expect(raw).toContain(`org:${a.orgId}`);
		expect(raw).not.toMatch(/secret-cache-detail|CHF/);
		const { rows } = await asOwner((client) => client.query("SELECT currency FROM public.company_settings WHERE org_id = $1", [a.orgId]));
		expect(rows).toEqual([{ currency: "CHF" }]);
	});
});
