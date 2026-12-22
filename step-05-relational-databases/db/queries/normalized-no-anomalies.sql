-- The same three anomalies, tried on the normalized tables. Run with:
--   npm run db:explore -- --branch step-05-dev --file db/queries/normalized-no-anomalies.sql
-- Everything is rolled back at the end.

-- @query Each stage keeps every sale: 245 sheet rows become 251 lines, and revenue never changes
SELECT 'sales_1nf' AS stage, count(*)::int AS lines, count(DISTINCT order_no)::int AS orders, sum(quantity * unit_price) AS revenue
FROM staging.sales_1nf WHERE org_id = 'demo'
UNION ALL
SELECT 'order_items_2nf', count(*)::int, count(DISTINCT order_no)::int, sum(quantity * unit_price)
FROM staging.order_items_2nf WHERE org_id = 'demo'
UNION ALL
SELECT 'order_items (3NF)', count(*)::int, count(DISTINCT order_id)::int, sum(quantity * unit_price)
FROM public.order_items WHERE org_id = 'demo';

-- @query Still broken at 2NF: Al-Noor's city is stored once per order
SELECT customer_city, count(*)::int AS orders
FROM staging.orders_2nf WHERE org_id = 'demo' AND customer_name = 'Al-Noor Traders'
GROUP BY customer_city;

-- @query Fixed at 3NF: one customer row, one city
SELECT name, email, city FROM public.customers WHERE org_id = 'demo' AND name = 'Al-Noor Traders';

-- @query No update anomaly: changing an email touches one row, and every order sees it
UPDATE public.customers SET email = 'purchasing@karachi-kitchen.example'
WHERE org_id = 'demo' AND name = 'Karachi Kitchen Supplies';

-- @query No insert anomaly: a product nobody has ordered yet
INSERT INTO public.products (org_id, category_id, name, list_price)
SELECT org_id, category_id, 'Stretch Film Dispenser', 3500
FROM public.categories WHERE org_id = 'demo' AND name = 'Packaging';

-- @query No delete anomaly: cancel Gulberg's only order (its lines first)...
DELETE FROM public.order_items
WHERE org_id = 'demo' AND order_id = (SELECT order_id FROM public.orders WHERE org_id = 'demo' AND order_no = 'SO-2026-0125');

-- @query ...then the order itself
DELETE FROM public.orders WHERE org_id = 'demo' AND order_no = 'SO-2026-0125';

-- @query The customer and the product are still there
SELECT 'customer' AS kind, name, email AS detail FROM public.customers WHERE org_id = 'demo' AND name = 'Gulberg Stationers'
UNION ALL
SELECT 'product', name, list_price::text FROM public.products WHERE org_id = 'demo' AND name = 'Pallet Wrap Film 500mm';

-- @query The copy on purpose: what each half of the year paid for shelves, beside today's catalog price
SELECT CASE WHEN o.order_date < '2026-07-01' THEN 'Jan to Jun' ELSE 'Jul to Dec' END AS sold,
       i.unit_price AS price_paid, p.list_price AS price_today, count(*)::int AS lines
FROM public.order_items i
JOIN public.orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
WHERE i.org_id = 'demo' AND p.name = 'Steel Shelf Unit (5-tier)'
GROUP BY 1, 2, 3 ORDER BY 1;
