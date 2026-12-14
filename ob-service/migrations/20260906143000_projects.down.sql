DROP TABLE IF EXISTS card_notes;
DROP TABLE IF EXISTS card_transitions;
DROP TABLE IF EXISTS card_labels;
DROP TABLE IF EXISTS project_cards;

ALTER TABLE invitations DROP CONSTRAINT IF EXISTS invitations_id_form_key;

DROP INDEX IF EXISTS forms_project_idx;
ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_project_fk;
ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_id_project_key;
ALTER TABLE forms DROP COLUMN IF EXISTS project_id;

DROP TABLE IF EXISTS project_labels;
DROP TABLE IF EXISTS project_stage_statuses;
DROP TABLE IF EXISTS project_stages;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS project_templates;
