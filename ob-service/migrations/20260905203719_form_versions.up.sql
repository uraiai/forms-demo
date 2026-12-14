-- An immutable, linear history of a form's shape.
--
-- A published form must not change under participants who already hold a draft
-- submission, so a submission pins the form_version_id it was served and keeps
-- validating against that. There is at most one unpublished (draft) version per
-- form at any time; publishing stamps it and the next edit opens version N+1.
CREATE TABLE form_versions (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    form_id      uuid        NOT NULL,
    clerk_org_id text        NOT NULL,
    version      integer     NOT NULL CHECK (version > 0),

    -- The authoring document: sections, fields, per-type config. Read whole,
    -- never queried into; `form_version_fields` is the relational projection.
    schema       jsonb       NOT NULL,

    -- Optimistic-concurrency token for the builder. An integer rather than
    -- updated_at: timestamp equality across a JSON round-trip invites precision
    -- bugs, and this makes the conflict check exactly `AND revision = $n`.
    revision     bigint      NOT NULL DEFAULT 0,

    published_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),

    UNIQUE (form_id, version),
    -- Target for child composite FKs, so a row can never drift org from its form.
    UNIQUE (id, clerk_org_id),
    FOREIGN KEY (form_id, clerk_org_id)
        REFERENCES forms (id, clerk_org_id) ON DELETE CASCADE
);

-- At most one draft per form, enforced by the database rather than by handlers.
CREATE UNIQUE INDEX form_versions_one_draft_idx
    ON form_versions (form_id) WHERE published_at IS NULL;

CREATE INDEX form_versions_form_idx ON form_versions (form_id, version DESC);

-- Immutability is the entire point of versioning, so it is enforced here and not
-- by convention. Publishing is itself an UPDATE, and passes because it is the
-- transition *out* of draft: OLD.published_at is still NULL at that moment.
CREATE OR REPLACE FUNCTION reject_published_version_update() RETURNS trigger AS $$
BEGIN
    IF OLD.published_at IS NOT NULL THEN
        RAISE EXCEPTION 'form_version % is published and immutable', OLD.id
            USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Postgres fires per-row triggers in name order, so the immutability check runs
-- before the updated_at stamp ('i' < 's').
CREATE TRIGGER form_versions_immutable_when_published
    BEFORE UPDATE ON form_versions
    FOR EACH ROW EXECUTE FUNCTION reject_published_version_update();

CREATE TRIGGER form_versions_set_updated_at
    BEFORE UPDATE ON form_versions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Write-once relational projection of a published version's fields.
--
-- Because published versions are immutable, this can never drift from `schema`.
-- It supplies submission-table column headers, CSV ordering, the analytics field
-- picker, and a real FK target for submission_answers.field_id / attachments.
CREATE TABLE form_version_fields (
    form_version_id  uuid    NOT NULL,
    field_id         text    NOT NULL,
    form_id          uuid    NOT NULL,
    clerk_org_id     text    NOT NULL,

    section_id       text    NOT NULL,
    section_position integer NOT NULL,
    field_position   integer NOT NULL,

    label            text    NOT NULL,
    field_type       text    NOT NULL,
    required         boolean NOT NULL,
    -- Choice list for select fields, as [{id, label}]; NULL for other types.
    options          jsonb,

    PRIMARY KEY (form_version_id, field_id),
    UNIQUE (form_version_id, field_id, clerk_org_id),
    FOREIGN KEY (form_version_id, clerk_org_id)
        REFERENCES form_versions (id, clerk_org_id) ON DELETE CASCADE
);

CREATE INDEX form_version_fields_order_idx
    ON form_version_fields (form_version_id, section_position, field_position);

-- Circular with form_versions.form_id, hence deferrable.
ALTER TABLE forms
    ADD CONSTRAINT forms_published_version_fk
    FOREIGN KEY (published_version_id) REFERENCES form_versions (id)
    DEFERRABLE INITIALLY DEFERRED;
