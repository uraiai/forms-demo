-- One knowledge collection per **form**, with each response in a folder of its
-- own, replacing one collection per submission.
--
-- The original shape is argued for in docs/response-knowledge.md, and the
-- argument turned on a fact that is no longer true: "the widget scopes by
-- collection id and by nothing else -- there is no per-document filter on the
-- way in". Urai's `search_documents` now takes a `path`, and its upload
-- endpoints file a document into a folder, so a form-wide collection can be
-- addressed one response at a time.
--
-- What this buys is the count. A form with 200 responses made 200 collections;
-- it now makes one, with 200 folders in it, and "search every response to this
-- form" stops needing 200 mounted ids.
--
-- What it costs is stated where it belongs, in the code and in the prompt: the
-- collection is the only *hard* boundary a chat thread has, so the submission
-- boundary is now an instruction the model follows rather than a wall it cannot
-- cross. See docs/response-knowledge.md.

-- DEPLOY ORDER MATTERS. Apply this with the binary that understands it, not
-- ahead of one that does not. The previous worker resolves a job through a
-- query that selects `submissions.urai_collection_id`, and it treats a failure
-- there as "this job has nothing to do" -- so an old binary draining the queue
-- below marks every re-index **done** without doing it, silently, and the
-- documents are never rebuilt. Observed exactly once, in development.
--
-- If that happens, the recovery is to re-enqueue: the jobs are idempotent and
-- read from Garage and the database, so nothing is lost but the time.

ALTER TABLE forms
    ADD COLUMN urai_collection_id uuid;

-- Re-index whatever was already pushed, through the outbox that already exists
-- rather than through a bespoke backfill. `put_answers` re-renders and re-files
-- a submitted response; `upload_file` re-reads the object and re-files the
-- attachment. Both are idempotent and both create the form's collection on
-- first use, so ordering does not matter.
INSERT INTO urai_jobs (kind, submission_id)
SELECT 'put_answers', s.id
FROM submissions s
WHERE s.urai_collection_id IS NOT NULL
  AND s.status = 'submitted';

INSERT INTO urai_jobs (kind, submission_id, attachment_id)
SELECT 'upload_file', a.submission_id, a.id
FROM attachments a
JOIN submissions s ON s.id = a.submission_id
WHERE s.urai_collection_id IS NOT NULL;

-- The old per-submission collections. Deleting one takes its documents with it,
-- which is what makes the re-push above a move rather than a duplication.
--
-- Order does not matter here, and must not be assumed to: every row in this
-- migration is inserted in one transaction, so they share a `created_at` and
-- the worker's `ORDER BY next_attempt_at, created_at` cannot separate them.
-- Nothing needs it to -- a delete removes the *old* collection and every
-- re-push writes to the form's new one, so the two never touch the same row.
INSERT INTO urai_jobs (kind, urai_id)
SELECT DISTINCT 'delete_collection', s.urai_collection_id
FROM submissions s
WHERE s.urai_collection_id IS NOT NULL;

-- The answers document is about to be rebuilt under a new id, so the old one
-- must not be deleted a second time by `put_answers`' own replace path -- the
-- collection delete above takes it.
UPDATE submissions SET urai_answers_document_id = NULL
WHERE urai_collection_id IS NOT NULL;

-- A submission's collection is now its form's, and its identity within that
-- collection is a folder named for its id. There is nothing left to store.
ALTER TABLE submissions
    DROP COLUMN urai_collection_id;
