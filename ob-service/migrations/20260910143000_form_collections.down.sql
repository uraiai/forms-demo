ALTER TABLE submissions
    ADD COLUMN urai_collection_id uuid;

ALTER TABLE forms
    DROP COLUMN urai_collection_id;
