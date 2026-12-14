-- Participants are not Clerk users. A form owner enters an email; we mint an
-- opaque token, email a link, and exchange that token for a long-lived cookie
-- session so the person can close the browser and come back.

CREATE TABLE invitations (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    form_id       uuid        NOT NULL,
    clerk_org_id  text        NOT NULL,

    -- text + lowercase-in-Rust rather than citext: sqlx has no Rust mapping for
    -- citext and the query macros fight it on every column.
    email         text        NOT NULL CHECK (email = lower(email)),

    -- SHA-256 of the token, never the token. We look the row up *by* hash, so a
    -- slow KDF would force a full table scan; the index lookup is also what
    -- makes the comparison constant-time.
    token_hash    bytea       NOT NULL UNIQUE,

    status        text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'opened', 'submitted', 'revoked')),
    opened_at     timestamptz,
    expires_at    timestamptz,
    send_count    integer     NOT NULL DEFAULT 0,
    last_sent_at  timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),

    UNIQUE (id, clerk_org_id),
    FOREIGN KEY (form_id, clerk_org_id)
        REFERENCES forms (id, clerk_org_id) ON DELETE CASCADE
);

-- Partial, so revoke-then-reinvite works: only live invitations are unique.
CREATE UNIQUE INDEX invitations_form_email_idx
    ON invitations (form_id, email) WHERE status <> 'revoked';
CREATE INDEX invitations_form_status_idx ON invitations (form_id, status);

CREATE TRIGGER invitations_set_updated_at
    BEFORE UPDATE ON invitations
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One row per delivery attempt. `invitations.last_sent_at` is denormalized for
-- cheap list rendering, but reminders need the full history.
CREATE TABLE invitation_deliveries (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    invitation_id   uuid        NOT NULL REFERENCES invitations (id) ON DELETE CASCADE,
    kind            text        NOT NULL
                    CHECK (kind IN ('invite', 'reminder', 'closing_soon')),
    status          text        NOT NULL CHECK (status IN ('sent', 'failed')),
    smtp_message_id text,
    error           text,
    sent_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invitation_deliveries_invitation_idx
    ON invitation_deliveries (invitation_id, sent_at DESC);

-- With raw SMTP, bounces arrive asynchronously or not at all. Recording hard
-- failures stops one typo'd domain in a bulk import from torching the relay's
-- reputation through endless retries.
CREATE TABLE email_suppressions (
    email      text        PRIMARY KEY CHECK (email = lower(email)),
    reason     text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE participant_sessions (
    id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    invitation_id     uuid        NOT NULL REFERENCES invitations (id) ON DELETE CASCADE,
    cookie_token_hash bytea       NOT NULL UNIQUE,
    expires_at        timestamptz NOT NULL,
    -- Revoking an invitation must kill live sessions too, or revoke is a no-op
    -- for anyone already holding a cookie.
    revoked_at        timestamptz,
    ip                inet,
    user_agent        text,
    last_seen_at      timestamptz NOT NULL DEFAULT now(),
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX participant_sessions_invitation_idx
    ON participant_sessions (invitation_id);

CREATE TABLE submissions (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    form_id         uuid        NOT NULL,
    -- Pinned at token exchange. The form may be edited afterwards; this
    -- respondent keeps validating against the version they were served.
    form_version_id uuid        NOT NULL,
    clerk_org_id    text        NOT NULL,
    invitation_id   uuid        NOT NULL UNIQUE
                    REFERENCES invitations (id) ON DELETE CASCADE,

    status          text        NOT NULL DEFAULT 'in_progress'
                    CHECK (status IN ('in_progress', 'submitted')),
    answers         jsonb       NOT NULL DEFAULT '{}',

    first_opened_at timestamptz,
    last_saved_at   timestamptz,
    submitted_at    timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),

    UNIQUE (id, clerk_org_id),
    FOREIGN KEY (form_id, clerk_org_id)
        REFERENCES forms (id, clerk_org_id) ON DELETE CASCADE,
    FOREIGN KEY (form_version_id, clerk_org_id)
        REFERENCES form_versions (id, clerk_org_id),
    CHECK ((status = 'submitted') = (submitted_at IS NOT NULL))
);

CREATE INDEX submissions_form_status_idx ON submissions (form_id, status);
-- Default jsonb_ops, not jsonb_path_ops: per-question drop-off uses the `?`
-- key-exists operator, which jsonb_path_ops does not support.
CREATE INDEX submissions_answers_gin ON submissions USING gin (answers);

CREATE TRIGGER submissions_set_updated_at
    BEFORE UPDATE ON submissions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The normalized explode, written only on submit. Drafts live in
-- `submissions.answers` and are never exploded.
CREATE TABLE submission_answers (
    id                  uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id       uuid    NOT NULL,
    -- Denormalized so analytics scopes with one predicate and never joins back
    -- to submissions.
    form_id             uuid    NOT NULL,
    form_version_id     uuid    NOT NULL,
    clerk_org_id        text    NOT NULL,

    field_id            text    NOT NULL,
    field_type          text    NOT NULL,
    -- Multi-select and file write one row per value; everything else uses 0.
    ordinal             integer NOT NULL DEFAULT 0,

    value_text          text,      -- text, email, and select OPTION IDS
    value_num           numeric,
    value_bool          boolean,
    value_date          date,
    value_attachment_id uuid,

    UNIQUE (submission_id, field_id, ordinal),
    CHECK (num_nonnulls(value_text, value_num, value_bool, value_date,
                        value_attachment_id) = 1),
    FOREIGN KEY (submission_id, clerk_org_id)
        REFERENCES submissions (id, clerk_org_id) ON DELETE CASCADE,
    -- Guarantees an answer names a field that really existed in that version.
    FOREIGN KEY (form_version_id, field_id)
        REFERENCES form_version_fields (form_version_id, field_id)
);

CREATE INDEX submission_answers_field_idx
    ON submission_answers (form_id, field_id);
CREATE INDEX submission_answers_submission_idx
    ON submission_answers (submission_id);
