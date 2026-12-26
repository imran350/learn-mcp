import { env } from "cloudflare:workers";
import { z } from "zod";
import { errorCode } from "./error-code.ts";
import { tenantKey, tenantName } from "./tenant/names.ts";
import type { ToolContext } from "./tools/context.ts";

/**
 * A company's own settings. Neon is the source of truth: the row is in the
 * company's own database (0011), under row-level security. Workers KV holds a
 * copy under the company's key, `org:<orgId>:settings`, so most reads don't
 * need a query.
 *
 * KV can be out of date for a minute or more in other parts of the world. That
 * is fine for a currency. It would not be for a role or a tier, so those are
 * never cached.
 */

export const settingsSchema = z.object({
	currency: z.string().regex(/^[A-Z]{3}$/).nullable().describe("The company's currency, as an ISO 4217 code such as PKR. Null: nobody has set it yet."),
	fiscalYearStartMonth: z.number().int().min(1).max(12).describe("The month the company's fiscal year starts, 1 (January) to 12."),
	monthlySalesThreshold: z.number().positive().nullable().describe("The monthly sales total the company wants to know it has reached. Null: no threshold."),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

/** What a company that never saved anything has. */
const DEFAULTS: CompanySettings = { currency: null, fiscalYearStartMonth: 1, monthlySalesThreshold: null };

const CACHE_KEY = "settings";
/**
 * How long a copy may live. Normally an update deletes it at once. But a read
 * that started just before an update can store the old values just after it, and
 * then this is what ends them.
 */
const CACHE_SECONDS = 300;
/** How long one Cloudflare location may reuse a read without asking KV again. 30 is KV's minimum. */
const EDGE_CACHE_SECONDS = 30;

const COLUMNS = `currency, fiscal_year_start_month AS "fiscalYearStartMonth", monthly_sales_threshold::float8 AS "monthlySalesThreshold"`;

/** The cache is only for speed, so when it fails the caller carries on without it. */
async function tryCache<T>(ctx: ToolContext, use: () => Promise<T>): Promise<T | undefined> {
	try {
		return await use();
	} catch (error) {
		console.error("Settings cache failed", { company: tenantName(ctx), requestId: ctx.requestId, code: errorCode(error) });
		return undefined;
	}
}

/** The company's settings: KV's copy if there is a good one, or else Neon's row. */
export async function readSettings(ctx: ToolContext): Promise<CompanySettings> {
	const key = tenantKey(ctx, CACHE_KEY);
	const cached = await tryCache(ctx, () => env.SETTINGS_CACHE.get(key, { type: "json", cacheTtl: EDGE_CACHE_SECONDS }));
	// Checked, not trusted: an earlier version of this code may have written it.
	const copy = settingsSchema.safeParse(cached);
	if (copy.success) return copy.data;

	const [row] = await ctx.forTenant((db) => db.companyQuery(`SELECT ${COLUMNS} FROM public.company_settings WHERE org_id = $1`));
	const settings = row ? settingsSchema.parse(row) : DEFAULTS;
	await tryCache(ctx, () => env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }));
	return settings;
}

/** Only what should change. Null for the threshold removes it. */
export interface SettingsChange {
	currency?: string;
	fiscalYearStartMonth?: number;
	monthlySalesThreshold?: number | null;
}

/**
 * Saves the change in Neon, then deletes KV's copy. In that order: the other
 * way round, a read in between would store the old values again. The caller
 * must have checked that the user is an admin.
 */
export async function saveSettings(ctx: ToolContext, change: SettingsChange): Promise<{ settings: CompanySettings; cacheCleared: boolean }> {
	// One statement, so two admins changing different settings can't undo each
	// other's change, as they could by reading the row and writing it back.
	const [row] = await ctx.forTenant(
		(db) =>
			db.companyQuery(
				`INSERT INTO public.company_settings AS s (org_id, currency, fiscal_year_start_month, monthly_sales_threshold)
				 VALUES ($1, $2::text, coalesce($3::smallint, ${DEFAULTS.fiscalYearStartMonth}), $4::numeric)
				 ON CONFLICT (org_id) DO UPDATE SET
				        currency = coalesce($2::text, s.currency),
				        fiscal_year_start_month = coalesce($3::smallint, s.fiscal_year_start_month),
				        monthly_sales_threshold = CASE WHEN $5::boolean THEN $4::numeric ELSE s.monthly_sales_threshold END,
				        updated_at = now()
				  WHERE s.org_id = $1
				 RETURNING ${COLUMNS}`,
				[
					change.currency ?? null,
					change.fiscalYearStartMonth ?? null,
					change.monthlySalesThreshold ?? null,
					// Null can mean "remove it" or "not mentioned", so say which.
					change.monthlySalesThreshold !== undefined,
				],
			),
		{ write: true },
	);
	const settings = settingsSchema.parse(row);
	const cleared = await tryCache(ctx, async () => {
		await env.SETTINGS_CACHE.delete(tenantKey(ctx, CACHE_KEY));
		return true;
	});
	return { settings, cacheCleared: cleared === true };
}
