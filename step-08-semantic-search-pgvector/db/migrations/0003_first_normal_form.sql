-- FIRST NORMAL FORM (1NF): every cell holds one value, and there are no
-- repeating groups.
--
-- What breaks it in staging.flat_sales: product_name, product_category,
-- quantity and unit_price. Four rows hold lists in them, such as
-- 'Packing Tape (6-pack); Bubble Wrap Roll 50m' with quantity '4; 2'. That is
-- also why quantity and unit_price had to be text, which can't be summed.
--
-- The fix: one row per product on the order, with real number types. The
-- customer and product details are still repeated on every row. That's 2NF's
-- and 3NF's job.

CREATE TABLE staging.sales_1nf (
	org_id           text           NOT NULL,
	order_no         text           NOT NULL,
	line_no          integer        NOT NULL CHECK (line_no > 0),
	order_date       date           NOT NULL,
	customer_name    text           NOT NULL,
	customer_email   text           NOT NULL,
	customer_city    text           NOT NULL,
	product_name     text           NOT NULL,
	product_category text           NOT NULL,
	quantity         integer        NOT NULL CHECK (quantity > 0),
	unit_price       numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_no, line_no),
	-- A product appears once per order, so this identifies a line as well.
	-- 2NF is judged against this key too.
	UNIQUE (org_id, order_no, product_name)
);

-- ROWS FROM splits the four lists side by side: first product with first
-- quantity, second with second. If one list were shorter, the gap would be
-- NULL and NOT NULL would stop the migration, so nothing is lost quietly.
INSERT INTO staging.sales_1nf (
	org_id, order_no, line_no, order_date, customer_name, customer_email, customer_city,
	product_name, product_category, quantity, unit_price
)
SELECT
	f.org_id,
	f.order_no,
	row_number() OVER (PARTITION BY f.org_id, f.order_no ORDER BY f.line_no, cell.position),
	f.order_date, f.customer_name, f.customer_email, f.customer_city,
	cell.product_name, cell.product_category, cell.quantity::integer, cell.unit_price::numeric(12, 2)
FROM staging.flat_sales AS f
CROSS JOIN LATERAL ROWS FROM (
	string_to_table(f.product_name, '; '),
	string_to_table(f.product_category, '; '),
	string_to_table(f.quantity, '; '),
	string_to_table(f.unit_price, '; ')
) WITH ORDINALITY AS cell (product_name, product_category, quantity, unit_price, position);

GRANT SELECT ON staging.sales_1nf TO stockroom_reader;
