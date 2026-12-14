DROP TABLE urai_jobs;

ALTER TABLE attachments
    DROP COLUMN urai_error,
    DROP COLUMN urai_status,
    DROP COLUMN urai_document_id;

ALTER TABLE submissions
    DROP COLUMN urai_answers_document_id,
    DROP COLUMN urai_collection_id;
