-- ROW-LEVEL SECURITY: Postgres itself hides every other company's rows.
--
-- Until now, one forgotten "WHERE org_id = $1" in a tool would have shown one
-- customer another customer's sales. From here on that query still returns only
-- the caller's rows, because every table below filters itself.
--
-- The company comes from app.tenant_id, which forTenant() sets for one
-- transaction from the verified token. When it isn't set, current_setting(...,
-- true) gives NULL, or '' on a connection that was used before. Neither equals
-- any company ID, so a query with no company sees nothing and can write nothing.

DO $$
DECLARE
	business_table regclass;
BEGIN
	-- Every table with an org_id, including the old sheet's 1NF and 2NF stages.
	-- A new business table needs the same statements in its own migration;
	-- test/data-matrix.test.ts fails until it has them.
	FOREACH business_table IN ARRAY ARRAY[
		'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
		'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
	]::regclass[]
	LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
		-- FORCE applies the policy to the table's owner as well. A role with
		-- BYPASSRLS still skips it, and Neon gives neondb_owner that. That is why
		-- the Worker connects as stockroom_connector, never as the owner.
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
		-- TO PUBLIC means every role, so a role added later is filtered too.
		-- USING: which rows a query can see, change or delete.
		-- WITH CHECK: which rows it may write.
		EXECUTE format(
			'CREATE POLICY company_isolation ON %s FOR ALL TO PUBLIC
			   USING (org_id = current_setting(''app.tenant_id'', true))
			   WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			business_table);
	END LOOP;
END
$$;

-- TRUNCATE empties a whole table and ignores every policy, so neither role
-- keeps it. The owner could grant it back to itself: this stops an accident,
-- not someone who holds the owner's password.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER, stockroom_connector;
-- The same for tables the owner creates later, in any schema.
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;
