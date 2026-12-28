-- Two roles from here on:
-- - the owner (neondb_owner) runs migrations and scripts, never a tool;
-- - stockroom_connector is the only role the Worker uses. It can read the
--   sales tables and add orders, and can't change the schema.
--
-- The role is made here, in SQL, on purpose. A role made in the Neon console
-- or API joins neon_superuser and gets BYPASSRLS, which skips every row-level
-- security policy. test/database.test.ts fails if this role ever has it.
--
-- NOLOGIN: it has no password yet. `npm run db:connector-password` (your dev
-- branch) and `npm run hyperdrive:create` (step-06) give it a random one, so
-- no password is ever in git or in a chat.

DO $$
BEGIN
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
		CREATE ROLE stockroom_connector NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
	END IF;
	EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_connector', current_database());
END
$$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

-- Reads: the five sales tables, and the old sheet compare_designs asks about.
GRANT SELECT ON public.customers, public.categories, public.products, public.orders, public.order_items TO stockroom_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- Writes: only what create_order needs. No UPDATE, DELETE or TRUNCATE
-- anywhere, so a bug in a tool can't change or erase a row that exists.
GRANT INSERT ON public.orders, public.order_items TO stockroom_connector;

-- No default privileges on purpose: a new table stays out of the Worker's
-- reach until its own migration grants it.

-- Step 05's read-only role is replaced. This changes only the Neon branch the
-- migration runs on, so step 05's server keeps its own working role.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM stockroom_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging REVOKE SELECT ON TABLES FROM stockroom_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM stockroom_reader;
REVOKE USAGE ON SCHEMA public, staging FROM stockroom_reader;
DO $$
BEGIN
	EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM stockroom_reader', current_database());
END
$$;
ALTER ROLE stockroom_reader NOLOGIN;
