-- THIRD NORMAL FORM (3NF): 2NF, and no non-key column depends on another
-- non-key column. Each fact is stored once, in the table it describes.
--
-- What breaks it: in staging.orders_2nf, customer_name and customer_city
-- depend on customer_email (who the customer is), not on the order. That's
-- why Al-Noor Traders can still have two cities: one copy per order.
--
-- The fix: a customers table, and orders point at it.
--
-- categories is a design choice, not a 3NF repair: products_2nf's category
-- depends only on the product. Giving categories a table means a product must
-- point at a real one, so 'Packing' can't creep back in as free text.
--
-- These are the real business tables, in the public schema. The company
-- (org_id) is the first column of every key, and of every foreign key, so a
-- row can't point at another company's row: Postgres refuses it, whatever the
-- code does. Row-level security adds to this in step 6.

CREATE TABLE public.customers (
	-- The same shape src/tenant.ts accepts. Every other table inherits this
	-- check, because its foreign keys lead back to customers or categories.
	org_id      text   NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	customer_id bigint NOT NULL GENERATED ALWAYS AS IDENTITY,
	name        text   NOT NULL CHECK (btrim(name) <> ''),
	email       text   NOT NULL CHECK (email LIKE '%_@_%'),
	city        text   NOT NULL CHECK (btrim(city) <> ''),
	PRIMARY KEY (org_id, customer_id),
	-- Unique per company: two companies may both sell to the same shop.
	UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
	org_id      text   NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	category_id bigint NOT NULL GENERATED ALWAYS AS IDENTITY,
	name        text   NOT NULL CHECK (btrim(name) <> ''),
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE public.products (
	org_id      text           NOT NULL,
	product_id  bigint         NOT NULL GENERATED ALWAYS AS IDENTITY,
	category_id bigint         NOT NULL,
	name        text           NOT NULL CHECK (btrim(name) <> ''),
	list_price  numeric(12, 2) NOT NULL CHECK (list_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
	org_id      text   NOT NULL,
	order_id    bigint NOT NULL GENERATED ALWAYS AS IDENTITY,
	customer_id bigint NOT NULL,
	order_no    text   NOT NULL CHECK (btrim(order_no) <> ''),
	order_date  date   NOT NULL,
	PRIMARY KEY (org_id, order_id),
	UNIQUE (org_id, order_no),
	FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
	org_id     text           NOT NULL,
	order_id   bigint         NOT NULL,
	line_no    integer        NOT NULL CHECK (line_no > 0),
	product_id bigint         NOT NULL,
	quantity   integer        NOT NULL CHECK (quantity > 0),
	-- A copy on purpose. It looks like products.list_price repeated, but it's a
	-- different fact: what this order paid. When the catalog price changes,
	-- past sales must not.
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_id, line_no),
	UNIQUE (org_id, order_id, product_id),
	FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- Postgres indexes primary and unique keys by itself, but not foreign keys.
CREATE INDEX products_category_idx ON public.products (org_id, category_id);
CREATE INDEX orders_customer_idx ON public.orders (org_id, customer_id);
CREATE INDEX orders_date_idx ON public.orders (org_id, order_date);
CREATE INDEX order_items_product_idx ON public.order_items (org_id, product_id);

-- One customer now has one city. Al-Noor Traders is in Islamabad; Rawalpindi
-- is an old branch address typed on some later orders. As in 0004, any
-- conflict not settled here would break UNIQUE (org_id, email).
INSERT INTO public.customers (org_id, name, email, city)
SELECT DISTINCT
	org_id,
	customer_name,
	customer_email,
	CASE WHEN customer_email = 'orders@alnoor-traders.example' AND customer_city = 'Rawalpindi'
		THEN 'Islamabad' ELSE customer_city END
FROM staging.orders_2nf
ORDER BY 1, 2;

INSERT INTO public.categories (org_id, name)
SELECT DISTINCT org_id, product_category
FROM staging.products_2nf
ORDER BY 1, 2;

INSERT INTO public.products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name, p.list_price
FROM staging.products_2nf AS p
JOIN public.categories AS c ON c.org_id = p.org_id AND c.name = p.product_category
ORDER BY p.org_id, p.product_name;

INSERT INTO public.orders (org_id, customer_id, order_no, order_date)
SELECT o.org_id, c.customer_id, o.order_no, o.order_date
FROM staging.orders_2nf AS o
JOIN public.customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.org_id, o.order_date, o.order_no;

INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT i.org_id, o.order_id, i.line_no, p.product_id, i.quantity, i.unit_price
FROM staging.order_items_2nf AS i
JOIN public.orders AS o ON o.org_id = i.org_id AND o.order_no = i.order_no
JOIN public.products AS p ON p.org_id = i.org_id AND p.name = i.product_name;

-- Normalizing must not lose or invent a sale. If the lines or the revenue
-- differ from 1NF, stop, and the whole migration rolls back.
DO $$
DECLARE
	lines_before bigint; revenue_before numeric;
	lines_after  bigint; revenue_after  numeric;
BEGIN
	SELECT count(*), sum(quantity * unit_price) INTO lines_before, revenue_before FROM staging.sales_1nf;
	SELECT count(*), sum(quantity * unit_price) INTO lines_after, revenue_after FROM public.order_items;
	IF (lines_before, revenue_before) IS DISTINCT FROM (lines_after, revenue_after) THEN
		RAISE EXCEPTION 'Normalizing changed the data: % lines worth % became % lines worth %',
			lines_before, revenue_before, lines_after, revenue_after;
	END IF;
END
$$;

-- 0001's default privilege already covers these; stated here for the reader.
GRANT SELECT ON public.customers, public.categories, public.products, public.orders, public.order_items TO stockroom_reader;
