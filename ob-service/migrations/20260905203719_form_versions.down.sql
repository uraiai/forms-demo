ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_published_version_fk;
DROP TABLE IF EXISTS form_version_fields;
DROP TABLE IF EXISTS form_versions;
DROP FUNCTION IF EXISTS reject_published_version_update();
