-- The palette the participant pages are drawn in, chosen per form.
--
-- Participant screens are deliberately a different colour from the team app,
-- so somebody filling in a form never mistakes it for the tool that built it --
-- hence rose by default, not the app's own indigo. Indigo is on the list for a
-- team that wants its forms to match anyway; that is their call to make.
--
-- A CHECK rather than a Postgres enum, the same as `invitations.source`: each
-- value is a palette prebuilt in ob-frontend/app/app.css plus a favicon in
-- public/, so a new one needs a release anyway, and widening a CHECK is a
-- one-line migration where altering an enum is not.
ALTER TABLE forms
    ADD COLUMN participant_theme text NOT NULL DEFAULT 'rose'
        CHECK (participant_theme IN ('rose', 'emerald', 'sky', 'amber', 'slate', 'indigo'));
