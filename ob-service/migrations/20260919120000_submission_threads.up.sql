-- The participant assistant's conversations, by thread id, against the
-- submission they were about.
--
-- The conversations themselves live in Urai's chat-service, filed under the
-- participant's chat id (an HMAC of the submission id; see
-- `auth::participant_agent::chat_user_id`). This table only remembers which
-- threads exist, so the response page can show them read-only beside the
-- answers. It holds no message text.
--
-- A set rather than a column: the widget can start a new conversation, so one
-- submission can have several.
--
-- `thread_id` arrives from the participant's browser and is not trusted to be
-- theirs. It does not need to be: the viewer asks chat-service for it under
-- *this* submission's chat id, and a thread filed under any other id comes back
-- as unavailable. The worst a forged row does is show that.
CREATE TABLE submission_threads (
    submission_id uuid        NOT NULL,
    clerk_org_id  text        NOT NULL,
    thread_id     text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),

    PRIMARY KEY (submission_id, thread_id),
    FOREIGN KEY (submission_id, clerk_org_id)
        REFERENCES submissions (id, clerk_org_id) ON DELETE CASCADE
);
