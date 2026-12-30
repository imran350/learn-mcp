-- What an order needs once people create it through a tool, not a spreadsheet.
--
-- created_by: the signed-in user's ID, from their verified token. Users live
--   in the auth database (D1), so there is no foreign key to them here.
-- request_id: the caller's own ID for "this one order". An AI app may send the
--   same call twice, for example after a timeout. The second call finds the
--   first one's order here instead of making a duplicate.
--
-- Both are empty on imported orders, which nobody created through a tool.
-- stockroom_connector needs no new grant: 0006 lets it add orders already.

ALTER TABLE public.orders
	ADD COLUMN created_by text CHECK (created_by ~ '^[A-Za-z0-9_-]{1,128}$'),
	ADD COLUMN request_id text CHECK (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
	ADD CONSTRAINT orders_created_together CHECK ((created_by IS NULL) = (request_id IS NULL)),
	-- The last line of defence against duplicates, whatever the code does. It
	-- includes the user, so one person can't run into another's request ID.
	-- NULLs never clash, so imported orders are unaffected.
	ADD CONSTRAINT orders_request_key UNIQUE (org_id, created_by, request_id);
