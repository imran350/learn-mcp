-- WHAT EACH COMPANY CAN SET FOR ITSELF.
--
-- One row per company that has saved something. No row means the defaults in
-- src/settings.ts. Like all business data it lives in the company's own
-- database, shared or dedicated. Workers KV holds only a copy, for speed.

CREATE TABLE public.company_settings (
	org_id                  text          PRIMARY KEY CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	-- An ISO 4217 code, such as PKR. Empty until an admin sets it: guessing a
	-- currency would be worse than saying it isn't known.
	currency                text          CHECK (currency ~ '^[A-Z]{3}$'),
	fiscal_year_start_month smallint      NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
	-- A month's sales total worth telling the company about. Empty: no threshold.
	monthly_sales_threshold numeric(14,2) CHECK (monthly_sales_threshold > 0),
	updated_at              timestamptz   NOT NULL DEFAULT now()
);

-- The same policy as every table with an org_id (0009).
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON public.company_settings FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: settings are changed, never removed. Postgres can't tell an admin
-- from a member, so the tool checks the role.
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_connector;
