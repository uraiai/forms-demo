-- Files a participant attached to a `file` question.
--
-- The bytes live in object storage; this table is the index over them, and the
-- only thing that knows an object key. Nothing outside this table ever
-- constructs a key, so a request cannot name an object it was not given.
CREATE TABLE attachments (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id  uuid        NOT NULL,
    form_id        uuid        NOT NULL,
    clerk_org_id   text        NOT NULL,
    -- Which question it answers. An attachment is meaningless without one, and
    -- it is what bounds `max_files` and what submit re-checks.
    field_id       text        NOT NULL,

    -- Server-generated, never derived from anything the client sent: the
    -- filename is data, not a path.
    storage_key    text        NOT NULL UNIQUE,
    -- The name the participant's browser gave, kept only for display and for
    -- the download's Content-Disposition.
    filename       text        NOT NULL,
    content_type   text        NOT NULL,
    size_bytes     bigint      NOT NULL CHECK (size_bytes >= 0),
    -- SHA-256 of the bytes as stored, so a download can be checked against what
    -- was accepted and a re-upload of the same file is recognisable.
    checksum       bytea       NOT NULL,

    uploaded_at    timestamptz NOT NULL DEFAULT now(),

    UNIQUE (id, clerk_org_id),
    FOREIGN KEY (submission_id, clerk_org_id)
        REFERENCES submissions (id, clerk_org_id) ON DELETE CASCADE
);

CREATE INDEX attachments_submission_field_idx
    ON attachments (submission_id, field_id);

-- Now that attachments exist, a file answer can be made to reference a real one.
-- Without this, a participant could submit any uuid at all and the answer would
-- point at nothing -- or at somebody else's file.
ALTER TABLE submission_answers
    ADD CONSTRAINT submission_answers_attachment_fk
    FOREIGN KEY (value_attachment_id) REFERENCES attachments (id) ON DELETE CASCADE;
