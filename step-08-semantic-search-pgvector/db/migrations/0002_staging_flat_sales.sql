-- The spreadsheet, as it arrived: one row per order line for a year of a
-- demo distributor's sales (prices in PKR). Every row repeats the customer's
-- name, email and city and the product's name, category and price. That
-- repetition is the problem the next migrations fix through 1NF, 2NF and 3NF.
--
-- It lives in its own schema, staging, so nobody mistakes it for the real
-- design. The rows belong to the demo company (org_id 'demo'): every business
-- row in this server carries the company that owns it, even raw imports.
--
-- The data is made by fixed arithmetic, not random(), so every branch that
-- runs this file gets exactly the same 245 rows. It includes, on purpose:
-- - one customer (Al-Noor Traders) with two different cities on different rows;
-- - one product (Bubble Wrap Roll 50m) filed under two category spellings;
-- - a catalog price rise on 1 July for some products;
-- - four rows that put several products in one cell ("A; B");
-- - one customer and one product that appear on a single row only.

CREATE SCHEMA staging;

-- stockroom_reader may read everything in staging, including tables later
-- migrations add here (default privileges apply to tables the owner creates).
GRANT USAGE ON SCHEMA staging TO stockroom_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT SELECT ON TABLES TO stockroom_reader;

CREATE TABLE staging.flat_sales (
	org_id           text    NOT NULL,
	row_no           integer NOT NULL,  -- the spreadsheet's row number
	order_no         text    NOT NULL,
	line_no          integer NOT NULL,  -- the line within the order
	order_date       date    NOT NULL,
	customer_name    text    NOT NULL,
	customer_email   text    NOT NULL,
	customer_city    text    NOT NULL,
	product_name     text    NOT NULL,
	product_category text    NOT NULL,
	-- Text, like the spreadsheet cell, because a few cells hold a list ("4; 2").
	quantity         text    NOT NULL,
	unit_price       text    NOT NULL,
	PRIMARY KEY (org_id, row_no)
);

-- Explicit too, for readers of this file: the default privilege above already covers it.
GRANT SELECT ON staging.flat_sales TO stockroom_reader;

WITH customers (idx, name, email, city) AS (
	VALUES
		(1, 'Al-Noor Traders',           'orders@alnoor-traders.example',    'Islamabad'),
		(2, 'Karachi Kitchen Supplies',  'buying@karachi-kitchen.example',   'Karachi'),
		(3, 'Lahore Home Mart',          'accounts@lahore-homemart.example', 'Lahore'),
		(4, 'Faisal Packaging Co.',      'purchase@faisal-packaging.example','Faisalabad'),
		(5, 'Multan Office World',       'hello@multan-office.example',      'Multan'),
		(6, 'Peshawar Cash & Carry',     'procurement@pesh-cc.example',      'Peshawar'),
		(7, 'Clifton Corner Store',      'owner@clifton-corner.example',     'Karachi'),
		(8, 'Model Town Retail',         'info@modeltown-retail.example',    'Lahore')
),
-- price_h1 until 30 June, price_h2 from 1 July (some products went up).
products (idx, name, category, price_h1, price_h2) AS (
	VALUES
		(1,  'Steel Shelf Unit (5-tier)',      'Storage',   18500, 19900),
		(2,  'Plastic Storage Bin 40L',        'Storage',    2200,  2200),
		(3,  'Packing Tape (6-pack)',          'Packaging',   950,  1050),
		(4,  'Bubble Wrap Roll 50m',           'Packaging',  2400,  2400),
		(5,  'Cardboard Box Medium (25-pack)', 'Packaging',  3750,  3990),
		(6,  'Floor Cleaner 5L',               'Cleaning',   1650,  1650),
		(7,  'Microfiber Cloth (10-pack)',     'Cleaning',   1200,  1290),
		(8,  'A4 Paper Ream (500 sheets)',     'Office',     1450,  1580),
		(9,  'Ballpoint Pens (50-box)',        'Office',      900,   900),
		(10, 'Shipping Labels (500-roll)',     'Office',     2100,  2100)
),
-- 120 orders, one every three days from 2 January to 25 December 2026,
-- each with one to three lines.
orders AS (
	SELECT
		n,
		'SO-2026-' || lpad(n::text, 4, '0') AS order_no,
		date '2026-01-02' + (n - 1) * 3     AS order_date,
		((n * 5) % 8) + 1                   AS customer_idx,
		1 + (n * 7) % 3                     AS line_count
	FROM generate_series(1, 120) AS n
),
generated AS (
	SELECT
		o.order_no,
		k AS line_no,
		o.order_date,
		c.name AS customer_name,
		c.email AS customer_email,
		-- Someone kept typing Al-Noor's old branch city on some later orders.
		CASE WHEN c.idx = 1 AND o.order_date >= date '2026-08-15' AND o.n % 16 = 0
			THEN 'Rawalpindi' ELSE c.city END AS customer_city,
		p.name AS product_name,
		-- ...and someone else filed bubble wrap under "Packing" now and then.
		CASE WHEN p.idx = 4 AND o.n % 4 = 1 THEN 'Packing' ELSE p.category END AS product_category,
		(1 + (o.n * k * 7) % 6)::text AS quantity,
		(CASE WHEN o.order_date >= date '2026-07-01' THEN p.price_h2 ELSE p.price_h1 END)::numeric(10, 2)::text AS unit_price
	FROM orders AS o
	JOIN customers AS c ON c.idx = o.customer_idx
	CROSS JOIN LATERAL generate_series(1, o.line_count) AS k
	JOIN products AS p ON p.idx = ((o.n * 3 + k * 4) % 10) + 1
),
-- Rows typed by hand: four whole orders squeezed into one row each (several
-- products in one cell), and the only sale to Gulberg Stationers, which is
-- also the only sale of Pallet Wrap Film.
typed_by_hand (order_no, line_no, order_date, customer_name, customer_email, customer_city,
               product_name, product_category, quantity, unit_price) AS (
	VALUES
		('SO-2026-0121', 1, date '2026-03-11', 'Faisal Packaging Co.', 'purchase@faisal-packaging.example', 'Faisalabad',
		 'Packing Tape (6-pack); Bubble Wrap Roll 50m', 'Packaging; Packaging', '4; 2', '950.00; 2400.00'),
		('SO-2026-0122', 1, date '2026-05-20', 'Lahore Home Mart', 'accounts@lahore-homemart.example', 'Lahore',
		 'Floor Cleaner 5L; Microfiber Cloth (10-pack); Plastic Storage Bin 40L', 'Cleaning; Cleaning; Storage', '6; 3; 2', '1650.00; 1200.00; 2200.00'),
		('SO-2026-0123', 1, date '2026-08-04', 'Multan Office World', 'hello@multan-office.example', 'Multan',
		 'A4 Paper Ream (500 sheets); Ballpoint Pens (50-box)', 'Office; Office', '10; 2', '1580.00; 900.00'),
		('SO-2026-0124', 1, date '2026-11-17', 'Clifton Corner Store', 'owner@clifton-corner.example', 'Karachi',
		 'Cardboard Box Medium (25-pack); Packing Tape (6-pack); Shipping Labels (500-roll)', 'Packaging; Packaging; Office', '2; 5; 1', '3990.00; 1050.00; 2100.00'),
		('SO-2026-0125', 1, date '2026-10-14', 'Gulberg Stationers', 'gulberg.stationers@mail.example', 'Lahore',
		 'Pallet Wrap Film 500mm', 'Packaging', '2', '4200.00')
),
all_rows AS (
	SELECT * FROM generated
	UNION ALL
	SELECT * FROM typed_by_hand
)
INSERT INTO staging.flat_sales (
	org_id, row_no, order_no, line_no, order_date, customer_name, customer_email, customer_city,
	product_name, product_category, quantity, unit_price
)
SELECT
	'demo',
	row_number() OVER (ORDER BY order_date, order_no, line_no),
	order_no, line_no, order_date, customer_name, customer_email, customer_city,
	product_name, product_category, quantity, unit_price
FROM all_rows;
