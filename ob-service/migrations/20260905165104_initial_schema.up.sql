-- Shared updated_at trigger. Every table with an updated_at column attaches this
-- rather than relying on every UPDATE statement to remember.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE forms (
    id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Clerk Organizations are the source of truth for tenancy; we mirror the ids
    -- as text and own no users/orgs/memberships tables of our own.
    clerk_org_id              text        NOT NULL,
    created_by_clerk_user_id  text        NOT NULL,

    title                     text        NOT NULL,
    slug                      text,
    description               text,

    -- text + CHECK rather than a native enum: ALTER TYPE ... ADD VALUE cannot run
    -- inside the transaction sqlx wraps each migration in.
    status                    text        NOT NULL DEFAULT 'draft'
                                          CHECK (status IN ('draft', 'published', 'closed')),

    opens_at                  timestamptz,
    closes_at                 timestamptz,

    -- FK to form_versions is added in the slice-1 migration, once that table
    -- exists. It will be DEFERRABLE INITIALLY DEFERRED so publish stays one txn.
    published_version_id      uuid,

    -- Archiving is orthogonal to status, not a status value: folding it into
    -- status would destroy the record of whether an archived form was closed.
    archived_at               timestamptz,
    archived_by_clerk_user_id text,

    allow_edit_after_submit   boolean     NOT NULL DEFAULT false,
    require_email_otp         boolean     NOT NULL DEFAULT false,

    created_at                timestamptz NOT NULL DEFAULT now(),
    updated_at                timestamptz NOT NULL DEFAULT now(),

    CHECK ((archived_at IS NULL) = (archived_by_clerk_user_id IS NULL)),
    CHECK (closes_at IS NULL OR opens_at IS NULL OR closes_at > opens_at),

    -- Target for the composite foreign keys every child table uses, so Postgres
    -- guarantees a child's org always matches its parent form's org.
    UNIQUE (id, clerk_org_id)
);

COMMENT ON COLUMN forms.closes_at IS
    'NULL means the form never auto-closes; only an explicit status change to ''closed'' stops submissions.';

CREATE INDEX forms_org_idx ON forms (clerk_org_id, created_at DESC);
CREATE UNIQUE INDEX forms_org_slug_idx ON forms (clerk_org_id, slug) WHERE slug IS NOT NULL;

CREATE TRIGGER forms_set_updated_at
    BEFORE UPDATE ON forms
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
