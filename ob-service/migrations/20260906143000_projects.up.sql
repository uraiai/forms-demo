-- Projects: what a team does with a submission after it arrives.
--
-- A project is an ordered set of stages that submissions are walked through,
-- rendered as a board. Cards exist per *invitation*, from the moment someone is
-- invited, so a board covers the whole lifecycle and not just the people who
-- finished.
--
-- Two rules shape everything below:
--
--   1. A card is either auto-tracked or pinned. While `auto_tracked` is true
--      the service owns its column and moves it as the participant progresses;
--      the first move to a *different* column pins it, and lifecycle events
--      stop touching it. A submit must never yank a card out of "Interview".
--
--   2. `card_transitions` answers "how does the board move". It is NOT the
--      response-lifecycle funnel -- `repo::submissions::funnel` already answers
--      that from timestamps. Deriving one from the other is wrong in both
--      directions: two statuses mapped to one column produce a lifecycle change
--      with no stage change and hence no row, and a pinned card produces no row
--      at all.

-- A reusable lane structure. `clerk_org_id IS NULL` means built-in: shipped
-- with the product and adoptable by every org. An org's own template carries
-- its id and is visible only to it.
CREATE TABLE project_templates (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    clerk_org_id text,
    -- Stable handle for a built-in, so a later migration can amend one rather
    -- than seeding a duplicate. NULL for org-authored templates.
    slug         text,

    name         text        NOT NULL,
    description  text,

    -- The lane structure as a document: stages, their system-status mapping,
    -- and labels. Read whole and copied on adopt, never queried into -- the
    -- same reason `form_versions.schema` is jsonb.
    definition   jsonb       NOT NULL,

    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),

    CHECK ((slug IS NULL) OR (clerk_org_id IS NULL))
);

CREATE UNIQUE INDEX project_templates_slug_idx
    ON project_templates (slug) WHERE slug IS NOT NULL;
CREATE INDEX project_templates_org_idx ON project_templates (clerk_org_id);

CREATE TRIGGER project_templates_set_updated_at
    BEFORE UPDATE ON project_templates
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- An instantiation of a template: the actual board, with real stage rows.
--
-- Adopting a template COPIES its definition rather than linking to it, for the
-- same reason `form_version_fields` is a projection: a board must not reshape
-- under cards already moving through it. `created_from_template_id` is
-- provenance only and nothing reads through it.
CREATE TABLE projects (
    id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    clerk_org_id             text        NOT NULL,
    created_by_clerk_user_id text        NOT NULL,

    name                     text        NOT NULL,
    description              text,

    created_from_template_id uuid        REFERENCES project_templates (id) ON DELETE SET NULL,

    -- Projects are archived, never deleted: `forms.project_id` is RESTRICT and
    -- the transition log would be shredded by a cascade.
    archived_at              timestamptz,

    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now(),

    -- Target for the composite foreign keys every child table uses.
    UNIQUE (id, clerk_org_id)
);

CREATE INDEX projects_org_idx ON projects (clerk_org_id, created_at DESC);

CREATE TRIGGER projects_set_updated_at
    BEFORE UPDATE ON projects
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- One column of the board.
--
-- `kind = 'system'` means the stage absorbs one or more lifecycle statuses (see
-- project_stage_statuses) and cards arrive in it automatically; 'manual' means
-- a person puts them there.
--
-- Stages are ARCHIVED, never deleted. The transition log points here, so a hard
-- delete either blocks on the card FK or shreds the funnel -- and cascading to
-- project_stage_statuses would silently unmap a status, after which every
-- affected card falls off the board with no error anywhere. Renaming a stage
-- rewrites history retroactively, which is the choice this codebase already
-- made for option labels: reference the id, display the current name.
CREATE TABLE project_stages (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id   uuid        NOT NULL,
    clerk_org_id text        NOT NULL,

    name         text        NOT NULL,
    description  text,
    position     integer     NOT NULL,
    kind         text        NOT NULL CHECK (kind IN ('system', 'manual')),

    archived_at  timestamptz,

    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),

    -- Both are FK targets: children scope by project, and the org chain needs
    -- the second. Redundant as indexes, required as constraints.
    UNIQUE (id, project_id),
    UNIQUE (id, clerk_org_id),
    FOREIGN KEY (project_id, clerk_org_id)
        REFERENCES projects (id, clerk_org_id) ON DELETE CASCADE
);

-- No UNIQUE on (project_id, position): reordering rewrites the list and a
-- unique constraint would reject the intermediate states.
CREATE INDEX project_stages_order_idx ON project_stages (project_id, position);

CREATE TRIGGER project_stages_set_updated_at
    BEFORE UPDATE ON project_stages
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Which column absorbs which lifecycle status.
--
-- This one table gives the owner all three configurations they asked for:
--   * HIDE a status  -- no row for it; its cards sit off the board
--   * RENAME it      -- just the stage's name
--   * COMBINE them   -- two rows pointing at one stage_id
--
-- The primary key is what guarantees a status lands in at most one column, in
-- the database rather than in a handler.
CREATE TABLE project_stage_statuses (
    project_id   uuid NOT NULL,
    clerk_org_id text NOT NULL,
    status       text NOT NULL
                 CHECK (status IN ('invited', 'in_progress', 'submitted', 'revoked')),
    stage_id     uuid NOT NULL,

    PRIMARY KEY (project_id, status),
    FOREIGN KEY (project_id, clerk_org_id)
        REFERENCES projects (id, clerk_org_id) ON DELETE CASCADE,
    -- CASCADE is a backstop only: nothing in the service hard-deletes a stage.
    FOREIGN KEY (stage_id, project_id)
        REFERENCES project_stages (id, project_id) ON DELETE CASCADE
);

CREATE INDEX project_stage_statuses_stage_idx ON project_stage_statuses (stage_id);

-- Board-scoped labels, so a label means the same thing in every column and a
-- template can ship a starting set.
CREATE TABLE project_labels (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id   uuid        NOT NULL,
    clerk_org_id text        NOT NULL,

    name         text        NOT NULL CHECK (length(btrim(name)) > 0),
    -- A palette token rather than a hex value: the UI themes these in light and
    -- dark, which it cannot do with an arbitrary colour.
    color        text        NOT NULL
                 CHECK (color IN ('gray', 'red', 'orange', 'amber', 'green',
                                  'teal', 'blue', 'indigo', 'purple', 'pink')),
    position     integer     NOT NULL,

    created_at   timestamptz NOT NULL DEFAULT now(),

    UNIQUE (id, project_id),
    UNIQUE (id, clerk_org_id),
    FOREIGN KEY (project_id, clerk_org_id)
        REFERENCES projects (id, clerk_org_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX project_labels_name_idx
    ON project_labels (project_id, lower(name));

-- A form feeds at most one board. One nullable column rather than a join table:
-- the relationship is one-to-many, and this is the only shape that lets
-- project_cards carry a composite FK to (form_id, project_id) -- see the note
-- on that constraint, which is what makes a silent detach impossible.
ALTER TABLE forms ADD COLUMN project_id uuid;

ALTER TABLE forms
    ADD CONSTRAINT forms_id_project_key UNIQUE (id, project_id);

-- RESTRICT, not SET NULL: `forms.clerk_org_id` is NOT NULL, and a two-column
-- SET NULL nulls BOTH columns -- accepted as DDL, then failing at runtime
-- inside whatever transaction deletes the project. Projects are archived
-- instead, so this never fires.
ALTER TABLE forms
    ADD CONSTRAINT forms_project_fk
    FOREIGN KEY (project_id, clerk_org_id)
    REFERENCES projects (id, clerk_org_id) ON DELETE RESTRICT;

CREATE INDEX forms_project_idx ON forms (project_id) WHERE project_id IS NOT NULL;

-- FK target for project_cards, so a card's form always matches its invitation's.
ALTER TABLE invitations
    ADD CONSTRAINT invitations_id_form_key UNIQUE (id, form_id);

-- One card per invitation.
--
-- `lifecycle_status` is stored rather than recomputed from invitations JOIN
-- submissions on every read, because it is what makes a remap one statement:
-- combining two statuses, or un-hiding one, is an UPDATE ... FROM
-- project_stage_statuses over the auto-tracked cards, with nothing to derive.
--
-- `stage_id` is NULL when the card's status maps to no column -- the owner has
-- hidden it. Such a card keeps its row, its notes and its history, and the
-- board surfaces it in an explicit tray rather than losing it.
CREATE TABLE project_cards (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id       uuid        NOT NULL,
    clerk_org_id     text        NOT NULL,
    form_id          uuid        NOT NULL,
    invitation_id    uuid        NOT NULL UNIQUE,

    -- Denormalized so a re-invite can find the card to repoint without joining
    -- back through a revoked invitation. Lowercased like `invitations.email`,
    -- or the lookup misses on case variance.
    email            text        NOT NULL CHECK (email = lower(email)),

    lifecycle_status text        NOT NULL DEFAULT 'invited'
                     CHECK (lifecycle_status IN
                            ('invited', 'in_progress', 'submitted', 'revoked')),

    stage_id         uuid,
    -- While true the service owns `stage_id`. Set false by a move to a
    -- DIFFERENT stage -- never by a reorder within one, or tidying the Invited
    -- column would silently unpin the whole cohort from lifecycle sync.
    auto_tracked     boolean     NOT NULL DEFAULT true,

    -- Stride 65536, midpoint on insert: 15 halvings before a renumber is
    -- needed. Deliberately not unique with stage_id -- see project_stages.
    position         integer     NOT NULL DEFAULT 0,

    priority         text        NOT NULL DEFAULT 'none'
                     CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent')),

    -- Redundant with the transition log, kept for the per-card "3d in this
    -- column" badge. Written in the same UPDATE as `stage_id` or it drifts.
    entered_stage_at timestamptz NOT NULL DEFAULT now(),

    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),

    UNIQUE (id, clerk_org_id),
    UNIQUE (id, project_id),

    FOREIGN KEY (project_id, clerk_org_id)
        REFERENCES projects (id, clerk_org_id) ON DELETE CASCADE,
    -- The load-bearing one. Detaching a form is `UPDATE forms SET project_id =
    -- NULL`, which this rejects while cards exist. Without it those cards keep
    -- rendering but stop moving forever, because sync_lifecycle resolves the
    -- board through forms.project_id -- a silent freeze with no signal.
    FOREIGN KEY (form_id, project_id)
        REFERENCES forms (id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (invitation_id, clerk_org_id)
        REFERENCES invitations (id, clerk_org_id) ON DELETE CASCADE,
    FOREIGN KEY (invitation_id, form_id)
        REFERENCES invitations (id, form_id) ON DELETE CASCADE,
    FOREIGN KEY (stage_id, project_id)
        REFERENCES project_stages (id, project_id)
);

-- Revoke-then-reinvite creates a NEW invitation (invitations_form_email_idx is
-- partial for exactly that reason), and the new invitation gets a fresh, empty
-- submission. So an unsubmitted card is REPOINTED at the new invitation -- the
-- "revoked by mistake" case, where stage, notes and history should survive --
-- while a re-invite after a real submission gets a SECOND card, leaving the
-- first attempt's answers reachable and keeping a backwards edge out of the log.
-- This partial index is what makes that rule enforceable.
CREATE UNIQUE INDEX project_cards_live_email_idx
    ON project_cards (project_id, form_id, email)
    WHERE lifecycle_status <> 'submitted';

CREATE INDEX project_cards_board_idx
    ON project_cards (project_id, stage_id, position);
CREATE INDEX project_cards_stage_idx
    ON project_cards (stage_id) WHERE lifecycle_status <> 'revoked';

CREATE TRIGGER project_cards_set_updated_at
    BEFORE UPDATE ON project_cards
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE card_labels (
    card_id      uuid        NOT NULL,
    label_id     uuid        NOT NULL,
    -- Carried so both composite FKs below can force the card and the label onto
    -- the same board.
    project_id   uuid        NOT NULL,
    clerk_org_id text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),

    PRIMARY KEY (card_id, label_id),
    FOREIGN KEY (card_id, project_id)
        REFERENCES project_cards (id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (label_id, project_id)
        REFERENCES project_labels (id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, clerk_org_id)
        REFERENCES projects (id, clerk_org_id) ON DELETE CASCADE
);

CREATE INDEX card_labels_label_idx ON card_labels (label_id);

-- Append-only record of every column change, the thing the funnel is computed
-- from. `moved_by_clerk_user_id IS NULL` means the service moved it, which is
-- also how "how much of this pipeline is automatic" gets answered.
--
-- `project_id` and `clerk_org_id` are denormalized so a funnel query scopes
-- with one predicate and never joins back, exactly as submission_answers does.
--
-- `from_stage_id IS NULL` is an arrival on the board (card created, or a hidden
-- status un-hidden); `to_stage_id IS NULL` is a departure from it.
CREATE TABLE card_transitions (
    id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    card_id                uuid        NOT NULL,
    project_id             uuid        NOT NULL,
    clerk_org_id           text        NOT NULL,
    -- Which attempt this belongs to. Once a person can hold two cards, a
    -- transition is meaningless without it -- and it cannot be backfilled.
    invitation_id          uuid        NOT NULL,

    from_stage_id          uuid,
    to_stage_id            uuid,
    moved_by_clerk_user_id text,

    occurred_at            timestamptz NOT NULL DEFAULT now(),

    -- A transition that changes nothing is a bug in the writer, not data.
    CHECK (from_stage_id IS DISTINCT FROM to_stage_id),

    FOREIGN KEY (card_id, project_id)
        REFERENCES project_cards (id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, clerk_org_id)
        REFERENCES projects (id, clerk_org_id) ON DELETE CASCADE,
    FOREIGN KEY (invitation_id, clerk_org_id)
        REFERENCES invitations (id, clerk_org_id) ON DELETE CASCADE,
    FOREIGN KEY (from_stage_id, project_id)
        REFERENCES project_stages (id, project_id),
    FOREIGN KEY (to_stage_id, project_id)
        REFERENCES project_stages (id, project_id)
);

-- Serves the lead() window that pairs each arrival with the departure closing
-- it, which is how dwell time is computed.
CREATE INDEX card_transitions_span_idx
    ON card_transitions (project_id, card_id, occurred_at, id);
CREATE INDEX card_transitions_to_stage_idx
    ON card_transitions (to_stage_id) WHERE to_stage_id IS NOT NULL;

-- Flat, chronological notes. The only irreplaceable data on a card, which is
-- why detaching a form reports the note count before discarding anything.
CREATE TABLE card_notes (
    id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    card_id              uuid        NOT NULL,
    clerk_org_id         text        NOT NULL,
    -- Clerk owns users; this is an opaque id and the name is resolved in the
    -- browser against the org's memberships.
    author_clerk_user_id text        NOT NULL,

    body                 text        NOT NULL CHECK (length(btrim(body)) > 0),

    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),

    FOREIGN KEY (card_id, clerk_org_id)
        REFERENCES project_cards (id, clerk_org_id) ON DELETE CASCADE
);

CREATE INDEX card_notes_card_idx ON card_notes (card_id, created_at DESC);

CREATE TRIGGER card_notes_set_updated_at
    BEFORE UPDATE ON card_notes
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Built-in templates.
--
-- Between them they demonstrate all three system-status configurations, because
-- a template that only ever shows the default arrangement teaches the feature
-- nothing. Note that none of them maps `revoked`: a withdrawn invitation leaves
-- the board by default and shows up in the tray.
INSERT INTO project_templates (slug, name, description, definition) VALUES
('employee-onboarding',
 'Employee onboarding',
 'Track a new starter from invitation through paperwork to their first day.',
 '{
   "template_version": 1,
   "stages": [
     {"key": "invited",     "name": "Invited",     "kind": "system", "statuses": ["invited"],
      "description": "Sent the form, not opened yet."},
     {"key": "in_progress", "name": "Filling in",  "kind": "system", "statuses": ["in_progress"]},
     {"key": "submitted",   "name": "Submitted",   "kind": "system", "statuses": ["submitted"]},
     {"key": "documents",   "name": "Documents",   "kind": "manual",
      "description": "Checking right-to-work and payroll details."},
     {"key": "it_setup",    "name": "IT setup",    "kind": "manual"},
     {"key": "ready",       "name": "Ready to start", "kind": "manual"}
   ],
   "labels": [
     {"name": "Needs documents", "color": "amber"},
     {"name": "Blocked",         "color": "red"},
     {"name": "Starts soon",     "color": "purple"}
   ]
 }'::jsonb),

('hiring-pipeline',
 'Hiring pipeline',
 'An application funnel. Everyone who has not finished applying shares one column.',
 '{
   "template_version": 1,
   "stages": [
     {"key": "applying",  "name": "Applying", "kind": "system",
      "statuses": ["invited", "in_progress"],
      "description": "Invited or part-way through -- one column, because until it is submitted the difference does not change what you do."},
     {"key": "submitted", "name": "Applied",  "kind": "system", "statuses": ["submitted"]},
     {"key": "screening", "name": "Screening", "kind": "manual"},
     {"key": "interview", "name": "Interview", "kind": "manual"},
     {"key": "offer",     "name": "Offer",     "kind": "manual"},
     {"key": "hired",     "name": "Hired",     "kind": "manual"},
     {"key": "rejected",  "name": "Not moving forward", "kind": "manual"}
   ],
   "labels": [
     {"name": "Strong",    "color": "green"},
     {"name": "Follow up", "color": "blue"},
     {"name": "Referral",  "color": "purple"}
   ]
 }'::jsonb),

('review-queue',
 'Review queue',
 'For forms where nothing happens until it lands. People still filling it in stay off the board entirely.',
 '{
   "template_version": 1,
   "stages": [
     {"key": "to_review", "name": "To review", "kind": "system", "statuses": ["submitted"],
      "description": "The invited and in-progress statuses are deliberately unmapped, so the board only shows work that is actually ready."},
     {"key": "reviewing", "name": "Reviewing", "kind": "manual"},
     {"key": "done",      "name": "Done",      "kind": "manual"}
   ],
   "labels": [
     {"name": "Needs a second look", "color": "orange"},
     {"name": "Approved",            "color": "green"}
   ]
 }'::jsonb);
