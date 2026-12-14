-- What one person keeps in the sidebar.
--
-- The sidebar's Forms and Projects sections are two lists stacked: the ones
-- this member pinned, in the order they dragged them into, and then whatever
-- the org touched most recently. Recency needs no table -- `updated_at` already
-- answers it -- so this stores only the half a person decides.
--
-- Per *member of an org*, not per user: the same person in two orgs keeps two
-- sets of pins, and switching orgs must not carry one into the other.
--
-- Two nullable foreign keys rather than a (kind, target_id) pair, because the
-- pair cannot be a foreign key and a pinned form that has since been deleted
-- would sit here forever. `ON DELETE CASCADE` makes unpinning part of deleting,
-- which is the only place it could be forgotten.
CREATE TABLE user_pins (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    clerk_org_id  text        NOT NULL,
    clerk_user_id text        NOT NULL,

    form_id       uuid        REFERENCES forms(id) ON DELETE CASCADE,
    project_id    uuid        REFERENCES projects(id) ON DELETE CASCADE,

    -- Rank within its own list, from the client's ordering. Dense and rewritten
    -- whole on every reorder: a pinned list is a handful of rows one person
    -- owns, so there is no concurrent insert to leave room for and nothing that
    -- a fractional stride would buy.
    position      integer     NOT NULL,

    created_at    timestamptz NOT NULL DEFAULT now(),

    -- Exactly one target. A row that is both, or neither, is not a pin.
    CHECK ((form_id IS NULL) <> (project_id IS NULL))
);

-- Pinning the same thing twice is the same pin. Partial, because the NULL
-- column of every row of the other kind would otherwise collide.
CREATE UNIQUE INDEX user_pins_form_idx
    ON user_pins (clerk_org_id, clerk_user_id, form_id) WHERE form_id IS NOT NULL;
CREATE UNIQUE INDEX user_pins_project_idx
    ON user_pins (clerk_org_id, clerk_user_id, project_id) WHERE project_id IS NOT NULL;

-- The read the sidebar does on every navigation: one member's pins, in order.
CREATE INDEX user_pins_member_idx
    ON user_pins (clerk_org_id, clerk_user_id, position);
