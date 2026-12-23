import type { TenantDb } from "./client.ts";

/**
 * Asks one question of both designs: the flat sheet (staging.flat_sales) and
 * the normalized tables. The flat side is the query you would naturally write
 * against the sheet, so its answers show what the design costs.
 */

/** Each query returns (label, revenue) from the sheet and from the normalized tables. */
function comparison(flatLabel: string, normalizedLabel: string): string {
	// Called only with the constants below, never with tool input.
	//
	// A cell such as '4; 2' isn't a number, so the sheet can't add that row up:
	// it is left out here and counted separately.
	return `
		WITH flat AS (
			SELECT ${flatLabel} AS label,
			       sum(CASE WHEN quantity !~ ';' AND unit_price !~ ';' THEN quantity::numeric * unit_price::numeric END) AS revenue
			  FROM staging.flat_sales
			 WHERE org_id = $1
			 GROUP BY 1
		),
		normalized AS (
			SELECT ${normalizedLabel} AS label, sum(i.quantity * i.unit_price) AS revenue
			  FROM public.order_items i
			  JOIN public.orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
			  JOIN public.customers c  ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			  JOIN public.products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
			  JOIN public.categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
			 WHERE i.org_id = $1
			 GROUP BY 1
		)
		SELECT label, flat.revenue::float8 AS flat, normalized.revenue::float8 AS normalized,
		       (coalesce(flat.revenue, 0) - coalesce(normalized.revenue, 0))::float8 AS difference
		  FROM flat FULL JOIN normalized USING (label)
		 ORDER BY abs(coalesce(flat.revenue, 0) - coalesce(normalized.revenue, 0)) DESC, label`;
}

export const COMPARISONS = {
	revenue_by_city: comparison("customer_city", "c.city"),
	revenue_by_category: comparison("product_category", "g.name"),
	revenue_by_product: comparison("product_name", "p.name"),
	revenue_by_customer: comparison("customer_name", "c.name"),
	monthly_revenue: comparison("to_char(order_date, 'YYYY-MM')", "to_char(o.order_date, 'YYYY-MM')"),
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export const ANOMALY_KINDS = {
	conflicting_city: "Update anomaly: the customer's city is typed again on every row, and the copies disagree.",
	conflicting_category: "Update anomaly: the product's category is typed again on every row, and the copies disagree.",
	several_values_in_one_cell: "Not in first normal form: one cell lists several products, so the row can't be added up.",
	customer_on_one_order: "Delete anomaly: cancelling this one order would also erase the customer's email and city.",
	product_on_one_row: "Delete anomaly: deleting this one row would also erase the product's category and price.",
} as const;

export type AnomalyKind = keyof typeof ANOMALY_KINDS;

const ANOMALIES_SQL = `
	WITH sheet AS (SELECT * FROM staging.flat_sales WHERE org_id = $1),
	cities AS (SELECT customer_name AS subject, customer_city AS value, count(*) AS n FROM sheet GROUP BY 1, 2),
	categories AS (
		SELECT product_name AS subject, product_category AS value, count(*) AS n
		  FROM sheet WHERE product_name !~ ';' GROUP BY 1, 2
	)
	SELECT 'conflicting_city' AS kind, subject, string_agg(format('%s on %s rows', value, n), ', ' ORDER BY n DESC, value) AS detail
	  FROM cities GROUP BY subject HAVING count(*) > 1
	UNION ALL
	SELECT 'conflicting_category', subject, string_agg(format('%s on %s rows', value, n), ', ' ORDER BY n DESC, value)
	  FROM categories GROUP BY subject HAVING count(*) > 1
	UNION ALL
	SELECT 'several_values_in_one_cell', order_no, format('%s | quantities %s | prices %s', product_name, quantity, unit_price)
	  FROM sheet WHERE product_name ~ ';' OR quantity ~ ';' OR unit_price ~ ';'
	UNION ALL
	SELECT 'customer_on_one_order', customer_name, 'only on order ' || min(order_no)
	  FROM sheet GROUP BY customer_name HAVING count(DISTINCT order_no) = 1
	UNION ALL
	SELECT 'product_on_one_row', product, 'only on order ' || min(order_no)
	  FROM sheet CROSS JOIN LATERAL string_to_table(product_name, '; ') AS product GROUP BY product HAVING count(*) = 1
	ORDER BY 1, 2`;

const TOTALS_SQL = `
	SELECT
		(SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS sheet_rows,
		(SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1 AND (quantity ~ ';' OR unit_price ~ ';')) AS unreadable_rows,
		(SELECT coalesce(sum(CASE WHEN quantity !~ ';' AND unit_price !~ ';' THEN quantity::numeric * unit_price::numeric END), 0)::float8
		   FROM staging.flat_sales WHERE org_id = $1) AS flat,
		(SELECT coalesce(sum(quantity * unit_price), 0)::float8 FROM public.order_items WHERE org_id = $1) AS normalized`;

export type DesignRow = { label: string; flat: number | null; normalized: number | null; difference: number };
export type Anomaly = { kind: AnomalyKind; subject: string; detail: string };
export type Totals = { sheet_rows: number; unreadable_rows: number; flat: number; normalized: number };

export async function compareDesigns(
	db: TenantDb,
	question: ComparisonName,
): Promise<{ rows: DesignRow[]; anomalies: Anomaly[]; totals: Totals }> {
	const rows = await db.companyQuery<DesignRow>(COMPARISONS[question]);
	const anomalies = await db.companyQuery<Anomaly>(ANOMALIES_SQL);
	const [totals] = await db.companyQuery<Totals>(TOTALS_SQL);
	if (!totals) throw new Error("The totals query returned no row.");
	return { rows, anomalies, totals };
}
