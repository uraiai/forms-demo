-- Multi-page forms: where the participant had got to.
--
-- Pagination itself lives in the version's `schema` jsonb -- a page break is
-- section structure, and a pinned version must keep rendering the way it was
-- authored. Nothing about pages needs to be queryable, so nothing about pages
-- lands here. What does is one hint, so somebody who closes the tab on page 4
-- of 6 opens page 4.
--
-- A page is named by the id of the section that opens it, never by an index:
-- indices shift the moment a condition hides a page, so a saved index would
-- name a different page after the next answer.
ALTER TABLE submissions
    ADD COLUMN resume_section_id text;

COMMENT ON COLUMN submissions.resume_section_id IS
    'Section id opening the page this participant was last on. A hint only: one that no longer names a page in their pinned version is ignored, never an error.';
