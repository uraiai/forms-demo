-- Response knowledge: a Urai collection per submission, holding that
-- participant's uploads and their answers, so the chat beside a response can
-- read them. See docs/response-knowledge.md.

-- One collection per submission, created lazily by whichever comes first: the
-- participant's first indexable upload, or submit. NULL means nothing has been
-- pushed for this response yet -- which is most of them, most of the time.
ALTER TABLE submissions
    ADD COLUMN urai_collection_id       uuid,
    -- The answers rendered to Markdown. Urai never de-duplicates text, so
    -- replacing it means deleting this id first; that is the whole reason it is
    -- remembered rather than looked up.
    ADD COLUMN urai_answers_document_id uuid;

ALTER TABLE attachments
    ADD COLUMN urai_document_id uuid,
    -- NULL is a real state and the commonest one: this file predates response
    -- knowledge, or was uploaded while the feature was off. It is not the same
    -- as 'skipped', which is a decision we made about a file we saw.
    ADD COLUMN urai_status      text
                                CHECK (urai_status IN ('pending', 'ready', 'skipped', 'failed')),
    -- Urai's own error code, or why we never sent it.
    ADD COLUMN urai_error       text;

-- The outbox.
--
-- Indexing is not part of the transaction that accepts a file. A participant's
-- upload must not wait on a Urai round-trip and must not fail because Urai is
-- down -- their file is safe the moment the object and the row are written, and
-- being searchable is a consequence of that, not a condition of it.
--
-- So the handler writes a job here in the same statement it writes the row, and
-- a single task drains it. Deletion is why this table has no foreign key: a
-- delete job has to outlive the row whose document id it carries.
CREATE TABLE urai_jobs (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    kind            text        NOT NULL CHECK (kind IN (
                        'upload_file', 'put_answers', 'poll_document',
                        'delete_document', 'delete_collection'
                    )),

    -- Which submission's collection the job works in. Set for the two push
    -- kinds; the deletes carry an id that is all they need.
    submission_id   uuid,
    attachment_id   uuid,
    -- The collection or document to delete.
    urai_id         uuid,

    attempts        int         NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error      text,
    created_at      timestamptz NOT NULL DEFAULT now()
);

-- The worker's only query: the oldest job that is due. Ordering by creation
-- within that is what keeps an upload ahead of the delete that follows it.
CREATE INDEX urai_jobs_due ON urai_jobs (next_attempt_at, created_at);
