-- list_orders shows a company's orders newest first, one page at a time, and
-- each page starts after the last order of the page before. With this index
-- Postgres goes straight to that place and reads one page, however many
-- orders come before it. It reads the index backwards for "newest first".
--
-- order_no is there because several orders share a date: date and number
-- together put every order in one fixed place, so no page skips or repeats one.

CREATE INDEX orders_list_idx ON public.orders (org_id, order_date, order_no);

-- The new index starts with the same two columns, so it does this one's job too.
DROP INDEX public.orders_date_idx;
