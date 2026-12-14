ALTER TABLE invitations DROP COLUMN source;

ALTER TABLE forms
    DROP COLUMN participant_assistant,
    DROP COLUMN is_public;
