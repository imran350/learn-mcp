import { z } from "zod";
import type { TenantDb } from "./client.ts";

/** Lists a company's orders, newest first, one page at a time. */

export interface OrderFilters {
	from?: string;
	to?: string;
	/** Part of the customer's name, in any case. */
	customer?: string;
	/** Part of a product's name: keeps orders with at least one such line. */
	product?: string;
}

/** The last order on a page. The next page starts right after it. */
export interface Position {
	orderDate: string;
	orderNo: string;
}

export interface OrderSummary extends Record<string, unknown> {
	orderNo: string;
	orderDate: string;
	customer: string;
	city: string;
	lines: number;
	total: number;
}

export interface OrderPage {
	orders: OrderSummary[];
	/** Where the next page starts; undefined on the last page. */
	next?: Position;
	/** Every order that matches the filters, on all pages. */
	matchingOrders: number;
	matchingTotal: number;
}

// $1 the company, $2 and $3 the first and last day, $4 customer, $5 product.
// strpos, not LIKE: a % or _ in the user's text is then an ordinary character.
const MATCHING = `
	WITH matching AS (
		SELECT o.order_id, o.order_no, o.order_date, c.name AS customer, c.city
		  FROM public.orders o
		  JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		 WHERE o.org_id = $1
		   AND ($2::date IS NULL OR o.order_date >= $2::date)
		   AND ($3::date IS NULL OR o.order_date <= $3::date)
		   AND ($4::text IS NULL OR strpos(lower(c.name), lower($4::text)) > 0)
		   AND ($5::text IS NULL OR EXISTS (
		         SELECT 1 FROM public.order_items i
		           JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
		          WHERE i.org_id = $1 AND i.order_id = o.order_id
		            AND strpos(lower(p.name), lower($5::text)) > 0))
	)`;

// $6 and $7 the last order of the page before, $8 how many. The page is cut
// first, so only its own orders are added up.
const PAGE_SQL = `${MATCHING},
	page AS (
		SELECT * FROM matching
		 WHERE $6::date IS NULL OR (order_date, order_no) < ($6::date, $7::text)
		 ORDER BY order_date DESC, order_no DESC LIMIT $8
	)
	SELECT page.order_no AS "orderNo", page.order_date AS "orderDate", page.customer, page.city,
	       count(i.line_no)::int AS lines, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
	  FROM page LEFT JOIN public.order_items i ON i.org_id = $1 AND i.order_id = page.order_id
	 GROUP BY page.order_id, page.order_no, page.order_date, page.customer, page.city
	 ORDER BY page.order_date DESC, page.order_no DESC`;

const TOTALS_SQL = `${MATCHING}
	SELECT count(DISTINCT m.order_id)::int AS orders, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
	  FROM matching m LEFT JOIN public.order_items i ON i.org_id = $1 AND i.order_id = m.order_id`;

export async function listOrders(db: TenantDb, filters: OrderFilters, limit: number, after?: Position): Promise<OrderPage> {
	const where = [filters.from ?? null, filters.to ?? null, filters.customer ?? null, filters.product ?? null];
	// One row more than asked for, only to learn whether there is another page.
	const rows = await db.companyQuery<OrderSummary>(PAGE_SQL, [...where, after?.orderDate ?? null, after?.orderNo ?? null, limit + 1]);
	const [totals] = await db.companyQuery<{ orders: number; total: number }>(TOTALS_SQL, where);

	const orders = rows.slice(0, limit);
	const last = orders.at(-1);
	return {
		orders,
		next: rows.length > limit && last ? { orderDate: last.orderDate, orderNo: last.orderNo } : undefined,
		matchingOrders: totals?.orders ?? 0,
		matchingTotal: totals?.total ?? 0,
	};
}

/**
 * The cursor: the last order's date and number, the filters they belong to, and
 * the company and user it was made for. list_orders refuses it for anyone else.
 *
 * It is a bookmark, not a permission, so it isn't signed: someone who edits it
 * only moves around in their own list, because the company a query uses always
 * comes from the token. It leaves out order_id, which is counted across all
 * companies and would hint at how much the others sell.
 */
const cursorSchema = z.strictObject({
	orgId: z.string().min(1).max(128),
	userId: z.string().min(1).max(128),
	orderDate: z.iso.date(),
	orderNo: z.string().min(1).max(200),
	filters: z.strictObject({
		from: z.iso.date().optional(),
		to: z.iso.date().optional(),
		customer: z.string().max(200).optional(),
		product: z.string().max(200).optional(),
	}),
});
export type Cursor = z.infer<typeof cursorSchema>;

export function encodeCursor(cursor: Cursor): string {
	// Through bytes, because btoa alone fails on names outside Latin letters.
	const bytes = new TextEncoder().encode(JSON.stringify(cursor));
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Undefined for anything that isn't a cursor we made. */
export function decodeCursor(text: string): Cursor | undefined {
	try {
		const bytes = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
		return cursorSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes))).data;
	} catch {
		return undefined;
	}
}
