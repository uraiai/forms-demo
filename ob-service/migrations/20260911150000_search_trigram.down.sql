DROP INDEX IF EXISTS form_version_fields_options_trgm;
DROP INDEX IF EXISTS form_version_fields_label_trgm;
DROP INDEX IF EXISTS forms_description_trgm;
DROP INDEX IF EXISTS forms_title_trgm;

ALTER TABLE form_version_fields DROP COLUMN IF EXISTS options_text;

-- The extension is left installed. Dropping it would take any other trigram
-- index in the database with it, and it costs nothing to keep.
