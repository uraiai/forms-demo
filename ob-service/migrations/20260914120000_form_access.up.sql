-- Two per-form decisions about who reaches a form and what helps them fill it.
--
-- `is_public` opens a form to self-registration: anyone with its join link can
-- ask for an invitation to an address they type. It does not open the form
-- itself -- the link is still emailed, so every participant has still proven
-- an address, and everything downstream of an invitation (the cookie session,
-- the board card, revoke) works exactly as it does for one a member sent.
--
-- `participant_assistant` turns the chat beside the participant's form on or
-- off. Default on, because that is what every form did before this column:
-- whether the assistant exists at all is still the deployment's decision
-- (`URAI_PARTICIPANT_WIDGET_TOKEN`), and this can only narrow it.
ALTER TABLE forms
    ADD COLUMN is_public             boolean NOT NULL DEFAULT false,
    ADD COLUMN participant_assistant boolean NOT NULL DEFAULT true;

-- Who asked for the invitation: a member, or the participant through the join
-- link. Recorded because the two read differently on the invitations page, and
-- because "how did this person get in" is the first question about a stranger.
ALTER TABLE invitations
    ADD COLUMN source text NOT NULL DEFAULT 'team'
        CHECK (source IN ('team', 'self'));
