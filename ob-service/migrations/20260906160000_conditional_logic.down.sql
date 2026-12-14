ALTER TABLE form_version_fields DROP COLUMN IF EXISTS visible_if;
ALTER TABLE form_version_fields DROP COLUMN IF EXISTS field_key;
ALTER TABLE submissions DROP COLUMN IF EXISTS hidden_fields;
