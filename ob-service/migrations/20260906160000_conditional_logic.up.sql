-- Conditional logic: which questions a participant is actually asked.
--
-- Expressions live in the version's `schema` jsonb (read whole, never queried
-- into) and are evaluated server-side. What lands here is only what SQL has to
-- be able to answer without an evaluator.

-- Which questions this respondent was NOT asked, because logic hid them.
--
-- Analytics needs this and cannot derive it: "never saw this question" used to
-- be a property of the *version* -- `form_version_fields` recorded which fields
-- a version contained -- and conditions make it a property of the *submission*.
-- Without it, a question hidden for 90% of respondents reads as catastrophic
-- drop-off rather than as not applicable.
--
-- Always computed server-side from the answers being persisted, in the same
-- statement. A client that could supply it could hide a required question and
-- submit an empty form.
ALTER TABLE submissions
    ADD COLUMN hidden_fields text[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN submissions.hidden_fields IS
    'Field ids logic hid from this respondent. Distinct from an absent answer, which means they were asked and skipped it.';

-- No backfill and no index. Existing rows were served versions with no
-- conditions, so the empty default is already the truth; and the analytics
-- predicate lives inside a per-row FILTER on a join that no index can serve.

-- The write-once projection gains the two things a published version needs to
-- explain itself: the author's name for a field, and the condition that gated
-- it. Nullable, so historical rows read as "no key, always visible".
ALTER TABLE form_version_fields
    ADD COLUMN field_key text,
    ADD COLUMN visible_if text;

COMMENT ON COLUMN form_version_fields.field_key IS
    'Author-chosen name, used in expressions and as the CSV header. An alias -- field_id remains the identity.';
