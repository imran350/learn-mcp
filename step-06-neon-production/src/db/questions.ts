import type { TenantDb } from "./client.ts";

/**
 * The ten business questions. The model picks a name; it never writes SQL.
 *
 * Every query takes the same parameters: $1 the caller's company (filled in by
 * companyQuery), $2 and $3 an optional first and last day, $4 the row limit.
 * The strings joined below are all constants in this file, never tool input.
 */

// Every order line in the period with its order, customer, product and
// category. Each join matches org_id too, so filtering the lines on $1 keeps
// every joined row inside that company.
const SALES = `
	WITH sales AS (
		SELECT o.order_id, o.order_no, o.order_date, c.customer_id, c.name AS customer, c.city,
		       p.product_id, p.name AS product, g.name AS category,
		       i.quantity, i.unit_price, i.quantity * i.unit_price AS amount
		  FROM public.order_items i
		  JOIN public.orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
		  JOIN public.customers c  ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		  JOIN public.products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
		  JOIN public.categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
		 WHERE i.org_id = $1
		   AND ($2::date IS NULL OR o.order_date >= $2::date)
		   AND ($3::date IS NULL OR o.order_date <= $3::date)
	)`;

// Postgres adds up exact numerics; ::float8 only turns each finished total
// into a JSON number instead of text.
export const QUESTIONS = {
	monthly_revenue: {
		meaning: "Revenue and number of orders for each month, oldest first.",
		sql: `${SALES}
			SELECT to_char(order_date, 'YYYY-MM') AS month, count(DISTINCT order_id)::int AS orders, sum(amount)::float8 AS revenue
			  FROM sales GROUP BY 1 ORDER BY 1 LIMIT $4`,
	},
	top_products: {
		meaning: "Products that brought in the most revenue, highest first.",
		sql: `${SALES}
			SELECT product, category, sum(quantity)::int AS units_sold, sum(amount)::float8 AS revenue
			  FROM sales GROUP BY product_id, product, category ORDER BY sum(amount) DESC, product LIMIT $4`,
	},
	slow_products: {
		meaning: "Products that sold the fewest units, including those that sold none, fewest first.",
		sql: `${SALES}
			SELECT p.name AS product, coalesce(sum(s.quantity), 0)::int AS units_sold, coalesce(sum(s.amount), 0)::float8 AS revenue
			  FROM public.products p LEFT JOIN sales s ON s.product_id = p.product_id
			 WHERE p.org_id = $1
			 GROUP BY p.product_id, p.name ORDER BY 2, 1 LIMIT $4`,
	},
	best_customers: {
		meaning: "Customers who spent the most, highest first.",
		sql: `${SALES}
			SELECT customer, city, count(DISTINCT order_id)::int AS orders, sum(amount)::float8 AS revenue
			  FROM sales GROUP BY customer_id, customer, city ORDER BY sum(amount) DESC, customer LIMIT $4`,
	},
	quiet_customers: {
		meaning: "Customers by the date of their last order in the period, longest ago first. A null date means no order in the period.",
		sql: `${SALES}
			SELECT c.name AS customer, c.city, max(s.order_date) AS last_order_date, count(DISTINCT s.order_id)::int AS orders
			  FROM public.customers c LEFT JOIN sales s ON s.customer_id = c.customer_id
			 WHERE c.org_id = $1
			 GROUP BY c.customer_id, c.name, c.city ORDER BY 3 NULLS FIRST, 1 LIMIT $4`,
	},
	revenue_by_category: {
		meaning: "Revenue and units sold for each product category, highest revenue first.",
		sql: `${SALES}
			SELECT category, sum(quantity)::int AS units_sold, sum(amount)::float8 AS revenue
			  FROM sales GROUP BY 1 ORDER BY sum(amount) DESC, 1 LIMIT $4`,
	},
	revenue_by_city: {
		meaning: "Revenue, customers and orders for each customer city, highest revenue first.",
		sql: `${SALES}
			SELECT city, count(DISTINCT customer_id)::int AS customers, count(DISTINCT order_id)::int AS orders, sum(amount)::float8 AS revenue
			  FROM sales GROUP BY 1 ORDER BY sum(amount) DESC, 1 LIMIT $4`,
	},
	average_order_value: {
		meaning: "Number of orders, total revenue and the average value of an order.",
		sql: `${SALES}
			SELECT count(DISTINCT order_id)::int AS orders, sum(amount)::float8 AS revenue,
			       round(sum(amount) / count(DISTINCT order_id), 2)::float8 AS average_order_value
			  FROM sales HAVING count(*) > 0 LIMIT $4`,
	},
	largest_orders: {
		meaning: "The single orders worth the most, highest first.",
		sql: `${SALES}
			SELECT order_no, order_date, customer, count(*)::int AS lines, sum(amount)::float8 AS order_total
			  FROM sales GROUP BY order_id, order_no, order_date, customer ORDER BY sum(amount) DESC, order_no LIMIT $4`,
	},
	price_changes: {
		meaning: "Products sold at more than one price in the period, beside today's catalog price.",
		sql: `${SALES}
			SELECT s.product, min(s.unit_price)::float8 AS lowest_price_paid, max(s.unit_price)::float8 AS highest_price_paid,
			       p.list_price::float8 AS catalog_price_today
			  FROM sales s JOIN public.products p ON p.org_id = $1 AND p.product_id = s.product_id
			 GROUP BY s.product_id, s.product, p.list_price HAVING count(DISTINCT s.unit_price) > 1
			 ORDER BY 1 LIMIT $4`,
	},
} as const satisfies Record<string, { meaning: string; sql: string }>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export type Cell = string | number | null;
export type AnswerRow = Record<string, Cell>;

export interface Answer {
	rows: AnswerRow[];
	/** True when there were more rows than the limit. */
	truncated: boolean;
	/** The company's first and last order dates, whatever the period asked for. */
	firstOrderDate: string | null;
	lastOrderDate: string | null;
}

/** get_sales_summary's three groupings, and the question above that answers each. */
export const GROUPINGS = {
	month: "monthly_revenue",
	product: "top_products",
	customer: "best_customers",
} as const satisfies Record<string, QuestionName>;
export type Grouping = keyof typeof GROUPINGS;
export const GROUPS = Object.keys(GROUPINGS) as [Grouping, ...Grouping[]];

export interface SalesSummary extends Answer {
	/** Every order and all revenue in the period, not only the rows shown. */
	totalOrders: number;
	totalRevenue: number;
	revenueNotShown: number;
}

/** One grouping, with the period's overall totals beside it. */
export async function summarizeSales(
	db: TenantDb,
	groupBy: Grouping,
	options: { from?: string; to?: string; limit: number },
): Promise<SalesSummary> {
	const answer = await answerQuestion(db, GROUPINGS[groupBy], options);
	// No row at all when the period has no sales.
	const [overall] = await db.companyQuery<{ orders: number; revenue: number }>(QUESTIONS.average_order_value.sql, [
		options.from ?? null,
		options.to ?? null,
		1,
	]);
	const totalRevenue = overall?.revenue ?? 0;
	const shown = answer.rows.reduce((sum, row) => sum + Number(row.revenue), 0);
	return {
		...answer,
		totalOrders: overall?.orders ?? 0,
		totalRevenue,
		// To the cent: adding decimals in JavaScript leaves tiny errors behind.
		revenueNotShown: Math.round((totalRevenue - shown) * 100) / 100,
	};
}

export async function answerQuestion(
	db: TenantDb,
	question: QuestionName,
	options: { from?: string; to?: string; limit: number },
): Promise<Answer> {
	// One row more than asked for, only to learn whether there are more.
	const rows = await db.companyQuery<AnswerRow>(QUESTIONS[question].sql, [options.from ?? null, options.to ?? null, options.limit + 1]);
	const [range] = await db.companyQuery<{ first: string | null; last: string | null }>(
		"SELECT min(order_date) AS first, max(order_date) AS last FROM public.orders WHERE org_id = $1",
	);
	return {
		rows: rows.slice(0, options.limit),
		truncated: rows.length > options.limit,
		firstOrderDate: range?.first ?? null,
		lastOrderDate: range?.last ?? null,
	};
}
