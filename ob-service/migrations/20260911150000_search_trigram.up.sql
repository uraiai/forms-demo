-- Indexes for the forms half of `POST /api/search`.
--
-- `repo/search.rs` matches with `ILIKE '%term%'`, which is a substring search
-- rather than a stemmed one on purpose: a stemmer would cost the match that
-- makes `visa` find "Visa status (non-EU)". Postgres cannot serve a leading
-- wildcard from a btree, so until now every search was a sequential scan over
-- the tenant's titles and question labels. pg_trgm indexes the *trigrams* of a
-- string, which is exactly the shape `LIKE` needs, so the query below keeps its
-- meaning and stops being a scan.
--
-- The semantics do not move: a trigram index changes how `LIKE` is executed,
-- never what it matches. `escape_like` in `repo/search.rs` is still what makes
-- a user typing `100%` search for a string rather than write a pattern.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Option labels live inside a jsonb array, and a trigram index cannot reach
-- through `jsonb_array_elements` -- a set-returning function is not an
-- expression an index can be built on.
--
-- Generated rather than written at publish. `form_version_fields` is the
-- write-once projection of an immutable version, and its immutability is what
-- guarantees the projection can never drift from the schema it came from; a
-- column Postgres derives from `options` inherits that guarantee, where a
-- column the publish path wrote would be one more thing to keep in step.
-- It backfills every existing row as part of this ALTER, so there is no
-- separate backfill and no change to `repo::forms::publish_draft`.
--
-- `jsonb_path_query_array` and the jsonb-to-text cast are both IMMUTABLE
-- (checked: `provolatile = 'i'`), which is what makes this legal in a stored
-- generated column.
ALTER TABLE form_version_fields
    ADD COLUMN options_text text
    GENERATED ALWAYS AS (
        jsonb_path_query_array(coalesce(options, '[]'::jsonb), '$[*].label')::text
    ) STORED;

CREATE INDEX forms_title_trgm
    ON forms USING gin (title gin_trgm_ops);

CREATE INDEX forms_description_trgm
    ON forms USING gin (description gin_trgm_ops);

CREATE INDEX form_version_fields_label_trgm
    ON form_version_fields USING gin (label gin_trgm_ops);

CREATE INDEX form_version_fields_options_trgm
    ON form_version_fields USING gin (options_text gin_trgm_ops);
