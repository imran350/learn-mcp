-- The Worker connects to Neon as stockroom_reader, a role that can read
-- business tables and do nothing else. Every tool in this step only reads, so
-- a bug in one can't change or delete data.
--
-- The role is made here, in SQL, on purpose. A role made in the Neon console
-- or API joins neon_superuser, which can write every table and bypass
-- row-level security: the opposite of what we want.
--
-- It is created without a password (NOLOGIN). `npm run db:reader-password`
-- gives it a random one and writes the connection string to .dev.vars, so the
-- password is never in git or in a chat.

DO $$
BEGIN
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_reader') THEN
		CREATE ROLE stockroom_reader NOLOGIN;
	END IF;
	EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_reader', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO stockroom_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO stockroom_reader;

-- Tables the migration runner (the owner) creates later in public are
-- readable too. A migration that adds a new schema (such as staging) must
-- grant USAGE on it and add the same default privilege for it.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO stockroom_reader;
