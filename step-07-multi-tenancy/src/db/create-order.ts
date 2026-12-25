import { tenantKey } from "../tenant/names.ts";
import type { TenantDb } from "./client.ts";

/**
 * Creates one order with its lines. Run it inside one forTenant(..., { write:
 * true }) call: everything below is then a single transaction, so the order and
 * all its lines are saved, or nothing is.
 */

export interface NewOrder {
	/** The customer's email or exact name, in any case. */
	customer: string;
	items: { product: string; quantity: number }[];
	/** Undefined means today. */
	orderDate?: string;
	requestId: string;
}

export interface SavedOrder {
	orderNo: string;
	orderDate: string;
	customer: string;
	city: string;
	items: { product: string; quantity: number; unitPrice: number; lineTotal: number }[];
	total: number;
}

export type CreateOrderResult =
	/** `created` is false when this requestId had already made the order. */
	| { created: boolean; order: SavedOrder }
	/** Nothing was saved. Says what is wrong and how to put it right. */
	| { problem: string };

type OrderRow = {
	order_no: string;
	order_date: string;
	customer: string;
	email: string;
	city: string;
	product: string;
	quantity: number;
	unit_price: number;
	line_total: number;
	total: number;
};

// $2 the user, $3 the request ID. One row per line of that order.
const BY_REQUEST_SQL = `
	SELECT o.order_no, o.order_date, c.name AS customer, c.email, c.city, p.name AS product, i.quantity,
	       i.unit_price::float8 AS unit_price, (i.quantity * i.unit_price)::float8 AS line_total,
	       sum(i.quantity * i.unit_price) OVER ()::float8 AS total
	  FROM public.orders o
	  JOIN public.customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
	  JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
	  JOIN public.products p    ON p.org_id = i.org_id AND p.product_id = i.product_id
	 WHERE o.org_id = $1 AND o.created_by = $2 AND o.request_id = $3
	 ORDER BY i.line_no`;

const CUSTOMERS_SQL = `
	SELECT customer_id AS id, name, email FROM public.customers
	 WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2)) ORDER BY email`;

// $2 the product names asked for. No match gives one row with a null id.
const PRODUCTS_SQL = `
	SELECT asked.position::int AS position, p.product_id AS id, p.name
	  FROM unnest($2::text[]) WITH ORDINALITY AS asked (name, position)
	  LEFT JOIN public.products p ON p.org_id = $1 AND lower(p.name) = lower(asked.name)
	 ORDER BY asked.position`;

/** Up to five of the company's own names that share a word with $2. */
const similar = (table: "customers" | "products") => `
	SELECT name FROM public.${table}
	 WHERE org_id = $1
	   AND EXISTS (SELECT 1 FROM regexp_split_to_table(lower($2), '\\s+') AS word
	                WHERE length(word) >= 3 AND strpos(lower(name), word) > 0)
	 ORDER BY name LIMIT 5`;

// The next number for the order's year: one more than the highest so far, with
// at least four digits. Safe only under the lock taken in createOrder. If this
// user's request ID has an order already, it adds nothing and returns no row.
// $2 customer, $3 date, $4 user, $5 request ID.
const INSERT_ORDER_SQL = `
	WITH latest AS (
		SELECT to_char($3::date, 'YYYY') AS year,
		       coalesce(max(substring(order_no FROM '^SO-' || to_char($3::date, 'YYYY') || '-(\\d{1,9})$')::bigint), 0) + 1 AS n
		  FROM public.orders WHERE org_id = $1
	)
	INSERT INTO public.orders (org_id, customer_id, order_no, order_date, created_by, request_id)
	SELECT $1, $2::bigint, 'SO-' || year || '-' || lpad(n::text, greatest(4, length(n::text)), '0'), $3::date, $4, $5
	  FROM latest
	ON CONFLICT ON CONSTRAINT orders_request_key DO NOTHING
	RETURNING order_id AS id`;

// $2 the order, $3 product IDs, $4 quantities, in line order. The price is
// copied from the catalog here, inside Postgres, so neither the model nor this
// code ever handles a price, and a later catalog change won't touch this order.
const INSERT_ITEMS_SQL = `
	INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
	SELECT p.org_id, $2::bigint, line.line_no, p.product_id, line.quantity, p.list_price
	  FROM unnest($3::bigint[], $4::int[]) WITH ORDINALITY AS line (product_id, quantity, line_no)
	  JOIN public.products p ON p.org_id = $1 AND p.product_id = line.product_id
	RETURNING line_no`;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function findByRequest(db: TenantDb, userId: string, requestId: string): Promise<{ email: string; order: SavedOrder } | undefined> {
	const rows = await db.companyQuery<OrderRow>(BY_REQUEST_SQL, [userId, requestId]);
	const [first] = rows;
	if (!first) return undefined;
	return {
		email: first.email,
		order: {
			orderNo: first.order_no,
			orderDate: first.order_date,
			customer: first.customer,
			city: first.city,
			items: rows.map((r) => ({ product: r.product, quantity: r.quantity, unitPrice: r.unit_price, lineTotal: r.line_total })),
			total: first.total,
		},
	};
}

/** Whether a repeated request asks for the order that was saved the first time. */
function asksForSameOrder(asked: NewOrder, saved: { email: string; order: SavedOrder }): boolean {
	const { order, email } = saved;
	return (
		(same(asked.customer, email) || same(asked.customer, order.customer)) &&
		// No date means "today", and a retry just after midnight is still the same order.
		(asked.orderDate === undefined || asked.orderDate === order.orderDate) &&
		asked.items.length === order.items.length &&
		asked.items.every((item) => order.items.some((s) => same(s.product, item.product) && s.quantity === item.quantity))
	);
}

/** The answer when this requestId has an order already: that order, or what's wrong. */
function repeated(asked: NewOrder, earlier: { email: string; order: SavedOrder }): CreateOrderResult {
	if (asksForSameOrder(asked, earlier)) return { created: false, order: earlier.order };
	return {
		problem: `This requestId already made order ${earlier.order.orderNo}, with different details. That order is unchanged. If the user wants another order, call again with a new requestId.`,
	};
}

/** "Did you mean ...", from this company's own names only. */
async function suggest(db: TenantDb, table: "customers" | "products", name: string): Promise<string> {
	const rows = await db.companyQuery<{ name: string }>(similar(table), [name]);
	if (rows.length > 0) return `Similar names: ${rows.map((r) => r.name).join("; ")}.`;
	return `To see the ${table}, call answer_business_question with ${table === "customers" ? "quiet_customers" : "slow_products"}.`;
}

export async function createOrder(db: TenantDb, userId: string, asked: NewOrder): Promise<CreateOrderResult> {
	const earlier = await findByRequest(db, userId, asked.requestId);
	if (earlier) return repeated(asked, earlier);

	const customers = await db.companyQuery<{ id: string; name: string; email: string }>(CUSTOMERS_SQL, [asked.customer]);
	const [customer] = customers;
	if (!customer) return { problem: `No customer has the name or email "${asked.customer}". ${await suggest(db, "customers", asked.customer)}` };
	if (customers.length > 1) {
		return {
			problem: `${customers.length} customers match "${asked.customer}": ${customers
				.slice(0, 5)
				.map((c) => `${c.name} <${c.email}>`)
				.join("; ")}. Ask the user which one, then call again with that email.`,
		};
	}

	const matches = await db.companyQuery<{ position: number; id: string | null; name: string | null }>(PRODUCTS_SQL, [asked.items.map((i) => i.product)]);
	const productIds: string[] = [];
	for (const [index, item] of asked.items.entries()) {
		const found = matches.filter((m) => m.position === index + 1 && m.id !== null);
		// Two products may differ only in capitals; then the exact spelling decides.
		const product = found.length === 1 ? found[0] : found.find((m) => m.name === item.product);
		if (!product?.id) {
			if (found.length > 1) return { problem: `Several products match "${item.product}": ${found.map((m) => m.name).join("; ")}. Use the exact spelling.` };
			return { problem: `No product is called "${item.product}". ${await suggest(db, "products", item.product)}` };
		}
		if (productIds.includes(product.id)) {
			return { problem: `"${product.name}" is on the order twice. Send it once, with the quantities added together.` };
		}
		productIds.push(product.id);
	}

	// From here until the transaction ends, one order at a time per company, so
	// two calls at once can't take the same number. Other companies aren't held
	// up. It comes after the lookups to keep the wait short, and must be its own
	// query: a query sees only what was saved before it started.
	await db.catalogQuery("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [tenantKey(db, "new-order")]);

	const orderDate = asked.orderDate ?? new Date().toISOString().slice(0, 10);
	const [order] = await db.companyQuery<{ id: string }>(INSERT_ORDER_SQL, [customer.id, orderDate, userId, asked.requestId]);
	if (!order) {
		// The same call, sent twice at once, saved it while this one was looking things up.
		const winner = await findByRequest(db, userId, asked.requestId);
		if (!winner) throw new Error("The order wasn't saved.");
		return repeated(asked, winner);
	}
	const lines = await db.companyQuery(INSERT_ITEMS_SQL, [order.id, productIds, asked.items.map((i) => i.quantity)]);
	// A product deleted since the lookup would leave a line out. Throwing undoes the whole order.
	if (lines.length !== asked.items.length) throw new Error("Not every line was saved.");

	const saved = await findByRequest(db, userId, asked.requestId);
	if (!saved) throw new Error("The new order can't be read back.");
	return { created: true, order: saved.order };
}
