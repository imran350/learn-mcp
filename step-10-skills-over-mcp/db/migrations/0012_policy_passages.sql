-- SEARCH BY MEANING: a company's own policies, and what its products are for.
--
-- An embedding is a list of 1,024 numbers that stands for what a text means.
-- Texts that mean nearly the same thing get lists that point nearly the same
-- way, so "nearest" can answer a question that shares no words with the rule.
--
-- The embeddings live here, beside the business data, and not in a separate
-- vector database: the same row-level security then covers them, and a rule
-- and its embedding are saved, or lost, in the same transaction.

-- pgvector adds the vector type and the distance operators. An extension
-- belongs to one database, so every tenant database needs it.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per policy document. The company picks the ID, such as 'discounts',
-- because an answer cites it: a number would mean nothing to the reader.
CREATE TABLE public.policy_documents (
	org_id      text        NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
	document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(document_id) <= 64),
	title       text        NOT NULL CHECK (btrim(title) <> ''),
	-- Who added it: the user's ID from their verified token. Users live in the
	-- auth database (D1), so there is no foreign key to them here. Empty when
	-- an operator's script loaded the document.
	updated_by  text        CHECK (updated_by ~ '^[A-Za-z0-9_-]{1,128}$'),
	updated_at  timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, document_id)
);

-- One row per rule. A whole document as one passage would blur its rules into
-- one meaning; half a rule would lose its condition. The line is where the rule
-- starts in the document, so an answer can say "discounts, line 4".
CREATE TABLE public.policy_passages (
	org_id          text         NOT NULL,
	document_id     text         NOT NULL,
	line            integer      NOT NULL CHECK (line > 0),
	content         text         NOT NULL CHECK (btrim(content) <> ''),
	-- NOT NULL: a rule with no embedding could never be found, and nobody would
	-- notice. All zeros is refused too: it points nowhere, so its cosine
	-- distance to anything is NaN.
	embedding       vector(1024) NOT NULL CHECK (vector_norm(embedding) > 0),
	-- Distances between two models' embeddings mean nothing, so each row says
	-- which model made it, and a search can refuse to compare them.
	embedding_model text         NOT NULL CHECK (btrim(embedding_model) <> ''),
	PRIMARY KEY (org_id, document_id, line),
	-- The company is in the key, so a passage can't join another company's
	-- document. CASCADE: a document's rules go when it goes, never a few of them.
	FOREIGN KEY (org_id, document_id) REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- No vector index yet: a few dozen passages are read faster one by one. Adding
-- one, and when it starts to matter, is a later migration of its own.

-- The same policy as every table with an org_id (0009).
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON public.policy_documents FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON public.policy_passages FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The Worker's first and only DELETE. An admin replaces a document by deleting
-- it and adding the new version, in one transaction. The passages go through
-- the CASCADE above, so the Worker needs no right to delete them one by one.
--
-- No UPDATE on either table: nothing can then change a rule's words and leave
-- the old embedding beside them. Postgres can't tell an admin from a member, so
-- the tool checks the role, as it does for the settings (0011).
GRANT SELECT, INSERT, DELETE ON public.policy_documents TO stockroom_connector;
GRANT SELECT, INSERT ON public.policy_passages TO stockroom_connector;

-- What a product is for, in one plain sentence, and that sentence's embedding.
-- The name alone is a poor thing to search by meaning: "Pallet Wrap Film 500mm"
-- doesn't say that it keeps stacked goods together. The Worker can still only
-- read this table; the embeddings are filled in by the owner's script.
ALTER TABLE public.products
	ADD COLUMN description text CHECK (btrim(description) <> ''),
	ADD COLUMN description_embedding vector(1024) CHECK (vector_norm(description_embedding) > 0),
	ADD COLUMN description_embedding_model text CHECK (btrim(description_embedding_model) <> ''),
	-- An embedding always comes with its model and with the text it stands for.
	ADD CONSTRAINT products_embedding_complete CHECK (
		(description_embedding IS NULL) = (description_embedding_model IS NULL)
		AND (description_embedding IS NULL OR description IS NOT NULL)
	);

UPDATE public.products AS p
   SET description = d.description
  FROM (VALUES
	('Floor Cleaner 5L',            'A liquid for mopping tiled and vinyl floors in shops and offices.'),
	('Microfiber Cloth (10-pack)',  'Soft reusable cloths for dusting and for wiping glass and counters without scratches.'),
	('A4 Paper Ream (500 sheets)',  'Plain paper for everyday printing and photocopying.'),
	('Ballpoint Pens (50-box)',     'Pens for writing by hand, enough in one box for a whole office.'),
	('Shipping Labels (500-roll)',  'Blank sticky labels for putting an address on a parcel.'),
	('Bubble Wrap Roll 50m',        'Cushioning that protects glass and other breakable goods from knocks on the way.'),
	('Cardboard Box Medium (25-pack)', 'Medium-sized boxes for packing the orders you send to customers.'),
	('Packing Tape (6-pack)',       'Strong sticky tape for closing boxes and parcels.'),
	('Pallet Wrap Film 500mm',      'Stretch film that holds stacked goods together on a pallet while it is moved.'),
	('Plastic Storage Bin 40L',     'A 40-litre bin for keeping small items tidy on a shelf.'),
	('Steel Shelf Unit (5-tier)',   'Free-standing metal shelves with five levels, for heavy goods in a back room or warehouse.')
  ) AS d (name, description)
 WHERE p.org_id = 'demo' AND p.name = d.name;

-- A name with a typo above would match nothing, without an error. Stop instead,
-- and the whole migration rolls back.
DO $$
DECLARE
	missing text;
BEGIN
	SELECT string_agg(name, ', ') INTO missing FROM public.products WHERE org_id = 'demo' AND description IS NULL;
	IF missing IS NOT NULL THEN
		RAISE EXCEPTION 'These sample products have no description: %', missing;
	END IF;
END
$$;
