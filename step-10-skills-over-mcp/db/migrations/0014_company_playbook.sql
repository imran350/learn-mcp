-- EACH COMPANY'S OWN PLAYBOOK: its sales targets, product terms and sign-off steps.
--
-- One row per company that has saved something. The server builds the
-- company-playbook skill from it, and an app shows that skill to a model. So
-- these are a company's own words that a model will read: they are stored as
-- plain data, kept short, and quoted when they are shown.

CREATE TABLE public.company_playbook (
	org_id           text          PRIMARY KEY CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	-- Sales totals to aim for, in the company's own currency. Empty: not set.
	monthly_target   numeric(14,2) CHECK (monthly_target > 0),
	quarterly_target numeric(14,2) CHECK (quarterly_target > 0),
	yearly_target    numeric(14,2) CHECK (yearly_target > 0),
	-- One line of text each. src/playbook.ts has the exact limits, and refuses line
	-- breaks and hidden characters. These only make sure that nothing far too large
	-- gets in another way.
	product_terms    text[]        NOT NULL DEFAULT '{}'
		CHECK (cardinality(product_terms) <= 20 AND array_position(product_terms, NULL) IS NULL AND length(array_to_string(product_terms, '')) <= 4000),
	sign_off_steps   text[]        NOT NULL DEFAULT '{}'
		CHECK (cardinality(sign_off_steps) <= 10 AND array_position(sign_off_steps, NULL) IS NULL AND length(array_to_string(sign_off_steps, '')) <= 2000),
	-- The admin who saved it last. Empty: it came with the sample data.
	updated_by       text,
	updated_at       timestamptz   NOT NULL DEFAULT now()
);

-- The same policy as every table with an org_id (0009).
ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON public.company_playbook FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: a playbook is changed or emptied, never removed. Postgres can't tell
-- an admin from a member, so the tool checks the role.
GRANT SELECT, INSERT, UPDATE ON public.company_playbook TO stockroom_connector;
