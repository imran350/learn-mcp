-- The three anomalies of the flat spreadsheet table, staging.flat_sales.
-- Run with:
--   npm run db:explore -- --branch step-07-dev --file db/queries/flat-sales-anomalies.sql
-- Everything runs in one transaction that is rolled back at the end, so the
-- UPDATE, INSERT and DELETE below change nothing on the branch.

-- @query The table: 245 rows, one per order line, the customer and product repeated on each
SELECT row_no, order_no, line_no, order_date, customer_name, customer_city, product_name, quantity, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo'
ORDER BY row_no
LIMIT 6;

-- @query How often each customer's details are repeated (one copy per row)
SELECT customer_name, count(*) AS rows_repeating_their_email_and_city
FROM staging.flat_sales
WHERE org_id = 'demo'
GROUP BY customer_name
ORDER BY 2 DESC;

-- @query Not even 1NF: cells holding several products, quantities and prices
SELECT order_no, product_name, quantity, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo' AND product_name LIKE '%;%';

-- ── UPDATE ANOMALY ──────────────────────────────────────────────────────────
-- One fact (a customer's city, a product's category) is stored on many rows,
-- so a change has to reach every copy. Miss one and the table contradicts itself.

-- @query Update anomaly, already in the data: one customer, two cities; one product, two categories
SELECT 'customer' AS kind, customer_name AS name, string_agg(DISTINCT customer_city, ' / ') AS conflicting_values
FROM staging.flat_sales WHERE org_id = 'demo'
GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1
UNION ALL
SELECT 'product', product_name, string_agg(DISTINCT product_category, ' / ')
FROM staging.flat_sales WHERE org_id = 'demo' AND product_name NOT LIKE '%;%'
GROUP BY product_name HAVING count(DISTINCT product_category) > 1;

-- @query Update anomaly, live: Karachi Kitchen Supplies changes email, but the update reaches only their latest order
UPDATE staging.flat_sales
SET customer_email = 'purchasing@karachi-kitchen.example'
WHERE org_id = 'demo' AND order_no = (
	SELECT max(order_no) FROM staging.flat_sales
	WHERE org_id = 'demo' AND customer_name = 'Karachi Kitchen Supplies'
);

-- @query ...and now the table holds two emails for one customer: which one is right?
SELECT customer_email, count(*) AS rows
FROM staging.flat_sales
WHERE org_id = 'demo' AND customer_name = 'Karachi Kitchen Supplies'
GROUP BY customer_email;

-- ── INSERT ANOMALY ──────────────────────────────────────────────────────────
-- A row here IS an order line, so you can't record a product (or a customer)
-- until someone buys it.

-- @query Insert anomaly: add a new product to the catalog before anyone has ordered it
INSERT INTO staging.flat_sales (org_id, row_no, product_name, product_category, unit_price)
VALUES ('demo', 9001, 'Stretch Film Dispenser', 'Packaging', '3500.00');

-- @query The only way in is a fake order, which then counts as a real sale
INSERT INTO staging.flat_sales
	(org_id, row_no, order_no, line_no, order_date, customer_name, customer_email, customer_city,
	 product_name, product_category, quantity, unit_price)
VALUES
	('demo', 9002, 'NOT-AN-ORDER', 1, current_date, '(nobody)', '(none)', '(none)',
	 'Stretch Film Dispenser', 'Packaging', '0', '3500.00');

-- @query ...so "how many orders did we take?" is now wrong by one
SELECT count(DISTINCT order_no) AS orders_counted, count(DISTINCT order_no) - 1 AS real_orders
FROM staging.flat_sales
WHERE org_id = 'demo';

-- ── DELETE ANOMALY ──────────────────────────────────────────────────────────
-- Deleting an order line can delete facts that have nothing to do with the order.

-- @query Before: Gulberg Stationers and Pallet Wrap Film each appear on exactly one row
SELECT row_no, order_no, customer_name, customer_email, product_name, product_category, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo' AND (customer_name = 'Gulberg Stationers' OR product_name = 'Pallet Wrap Film 500mm');

-- @query Delete anomaly: cancel that one order
DELETE FROM staging.flat_sales
WHERE org_id = 'demo' AND order_no = 'SO-2026-0125';

-- @query After: the customer's email and city, and the product's category and price, are gone too
SELECT
	(SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND customer_name = 'Gulberg Stationers')     AS gulberg_rows_left,
	(SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND product_name = 'Pallet Wrap Film 500mm') AS pallet_wrap_rows_left;
