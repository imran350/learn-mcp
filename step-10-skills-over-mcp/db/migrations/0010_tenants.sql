-- WHICH DATABASE HOLDS EACH COMPANY'S DATA (TENANCY.md, section 3).
--
-- - No row: the shared tier. New companies are made at sign-up, in the auth
--   database, so most never have a row here.
-- - An enterprise row: the company has its own Neon database, reached through
--   the Hyperdrive binding named here.
--
-- The Worker reads the caller's row on every request, from the SHARED database
-- only. A dedicated database gets this table too, because it runs the same
-- migrations, but nothing reads it there.

CREATE TABLE public.tenants (
	org_id     text        PRIMARY KEY CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	tier       text        NOT NULL CHECK (tier IN ('shared', 'enterprise')),
	-- The binding's name in cloudflare.config.ts, never a connection string.
	-- UNIQUE: a dedicated database belongs to one company. Empty ones never clash.
	binding    text        UNIQUE CHECK (binding ~ '^HYPERDRIVE_[A-Z0-9_]{1,50}$'),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT tenants_binding_only_for_enterprise CHECK ((tier = 'enterprise') = (binding IS NOT NULL))
);

-- The same policy as every table with an org_id (0009): a company sees its own row only.
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON public.tenants FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Read only. A tier changes through `npm run tenant:set-tier`, run by an
-- operator as the owner, so no bug in a tool can move a company.
GRANT SELECT ON public.tenants TO stockroom_connector;
