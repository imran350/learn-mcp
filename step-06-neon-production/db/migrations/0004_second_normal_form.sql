-- SECOND NORMAL FORM (2NF): 1NF, and every non-key column depends on the
-- WHOLE key, not just part of it.
--
-- A line in staging.sales_1nf is identified by (org_id, order_no, product_name).
-- What breaks 2NF:
-- - order_date, customer_name, customer_email and customer_city depend on
--   order_no alone: they are the same whatever product is on the line;
-- - product_category depends on product_name alone, whatever the order.
-- quantity and unit_price are fine: how many, and at what price, needs both
-- the order and the product.
--
-- The fix: a table for each part of the key, and the lines keep only what
-- needs the whole key.

CREATE TABLE staging.orders_2nf (
	org_id         text NOT NULL,
	order_no       text NOT NULL,
	order_date     date NOT NULL,
	customer_name  text NOT NULL,
	customer_email text NOT NULL,
	customer_city  text NOT NULL,
	PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
	org_id           text           NOT NULL,
	product_name     text           NOT NULL,
	product_category text           NOT NULL,
	-- Today's catalog price: a fact about the product. It is a different fact
	-- from order_items.unit_price, the price one order paid.
	list_price       numeric(12, 2) NOT NULL CHECK (list_price >= 0),
	PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_items_2nf (
	org_id       text           NOT NULL,
	order_no     text           NOT NULL,
	line_no      integer        NOT NULL CHECK (line_no > 0),
	product_name text           NOT NULL,
	quantity     integer        NOT NULL CHECK (quantity > 0),
	unit_price   numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_no, line_no),
	UNIQUE (org_id, order_no, product_name),
	FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf (org_id, order_no),
	FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- DISTINCT folds the repeated copies into one row. If two lines of one order
-- disagreed, two rows would remain and the primary key would refuse them.
INSERT INTO staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- One product now has one category, so the sheet's disagreement has to be
-- settled. Bubble wrap is split almost evenly between 'Packaging' and
-- 'Packing', so counting can't decide: 'Packing' is a misspelling of our
-- category, and we say so here. Any other conflict would break the primary key.
WITH category AS (
	SELECT DISTINCT
		org_id,
		product_name,
		CASE product_category WHEN 'Packing' THEN 'Packaging' ELSE product_category END AS product_category
	FROM staging.sales_1nf
),
-- The sheet has no catalog price, so take the price of the latest sale.
latest_price AS (
	SELECT DISTINCT ON (org_id, product_name) org_id, product_name, unit_price
	FROM staging.sales_1nf
	ORDER BY org_id, product_name, order_date DESC, order_no DESC
)
INSERT INTO staging.products_2nf (org_id, product_name, product_category, list_price)
SELECT c.org_id, c.product_name, c.product_category, l.unit_price
FROM category AS c
JOIN latest_price AS l ON l.org_id = c.org_id AND l.product_name = c.product_name;

INSERT INTO staging.order_items_2nf (org_id, order_no, line_no, product_name, quantity, unit_price)
SELECT org_id, order_no, line_no, product_name, quantity, unit_price
FROM staging.sales_1nf;

GRANT SELECT ON staging.orders_2nf, staging.products_2nf, staging.order_items_2nf TO stockroom_reader;
