// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Free-text search over form *definitions*: titles, questions, and the
//! options a question offers.
//!
//! The other half of search reads a different index. What participants wrote
//! lives in Urai, is asynchronous, and answers "who mentioned Ontario"; this
//! half lives in Postgres, is exact, and answers "which form asks about
//! visas". They are kept apart because their failure modes are not alike -- one
//! can be a few seconds behind and the other cannot be wrong -- and joined only
//! in the response envelope.
//!
//! `ILIKE '%term%'` rather than `tsvector`, backed by a **pg_trgm GIN index**
//! (migration `20260911150000_search_trigram`). A stemmer would cost the
//! substring match that makes "visa" find "Visa status (non-EU)", and trigrams
//! are the shape a leading wildcard actually needs -- so the query below means
//! what it always meant and is no longer a sequential scan.
//!
//! `escape_like` is what a trigram index does *not* replace. An index changes
//! how `LIKE` is executed, never what it matches, so a user typing `100%` is
//! still searching for a string rather than writing a pattern.
//!
//! One honest limit: a two-character term contains no whole trigram, so
//! Postgres falls back to a scan for it. `routes::search::MIN_QUERY` is 2 and
//! stays 2 -- the corpus is one tenant's titles and question labels, and
//! raising the floor to 3 to keep the index busy would refuse "hr" and "ni" to
//! flatter a plan.
//!
//! Only the **published** version's questions are searchable.
//! `form_version_fields` is written at publish, so a draft's questions are not
//! in it. That is the honest behaviour rather than a limitation to hide: a
//! question nobody has published is not a question the form asks, and the
//! caller says so.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::OrgId;

/// One form that matched, and what in it did.
#[derive(Debug, Clone)]
pub struct FormMatch {
    pub id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub status: String,
    pub archived: bool,
    pub updated_at: DateTime<Utc>,
    /// True when the term is in the title or the description.
    pub title_match: bool,
    /// Labels of the published questions that matched, in document order.
    pub fields: Vec<String>,
}

/// Forms whose title, description, question labels or option labels contain
/// `term`.
///
/// `term` is matched as a substring and is escaped first: a user typing `100%`
/// is searching for a string, not writing a pattern, and an unescaped `%` here
/// would match every form in the organization.
pub async fn forms(
    db: &PgPool,
    org: &OrgId,
    term: &str,
    include_archived: bool,
    limit: i64,
) -> sqlx::Result<Vec<FormMatch>> {
    let pattern = format!("%{}%", escape_like(term));

    sqlx::query_as!(
        FormMatch,
        r#"WITH matched_fields AS (
             SELECT v.form_version_id, v.label, v.section_position, v.field_position
             FROM form_version_fields v
             WHERE v.clerk_org_id = $1
               -- `options_text` is the generated projection of the option
               -- labels. The jsonb they live in cannot carry a trigram index;
               -- a column derived from it can.
               AND (v.label ILIKE $2 OR v.options_text ILIKE $2)
           )
           SELECT f.id,
                  f.title,
                  f.description,
                  f.status,
                  (f.archived_at IS NOT NULL)                     AS "archived!",
                  f.updated_at,
                  -- `coalesce` around the comparison rather than around the
                  -- column: `coalesce(description, '') ILIKE $2` is an
                  -- expression, and the index is on the column. A NULL
                  -- description is not a match either way.
                  (f.title ILIKE $2
                   OR coalesce(f.description ILIKE $2, false))    AS "title_match!",
                  coalesce(
                    array_agg(m.label ORDER BY m.section_position, m.field_position)
                      FILTER (WHERE m.label IS NOT NULL),
                    ARRAY[]::text[]
                  )                                               AS "fields!: Vec<String>"
           FROM forms f
           LEFT JOIN matched_fields m ON m.form_version_id = f.published_version_id
           WHERE f.clerk_org_id = $1
             AND ($3 OR f.archived_at IS NULL)
           GROUP BY f.id
           HAVING (f.title ILIKE $2 OR coalesce(f.description ILIKE $2, false))
               OR count(m.label) > 0
           -- A title match is what somebody typing a form's name wants first.
           ORDER BY (f.title ILIKE $2) DESC, f.updated_at DESC
           LIMIT $4"#,
        org.as_str(),
        pattern,
        include_archived,
        limit
    )
    .fetch_all(db)
    .await
}

/// Escapes the three characters `ILIKE` treats as syntax.
///
/// The backslash goes first. Escaping it after `%` would double the escape
/// character this function had just inserted, and `100%` would come out as a
/// pattern that matches nothing rather than one that matches `100%`.
fn escape_like(term: &str) -> String {
    term.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

#[cfg(test)]
mod tests {
    use super::escape_like;

    #[test]
    fn a_wildcard_a_user_typed_is_a_character_not_a_pattern() {
        assert_eq!(escape_like("100%"), "100\\%");
        assert_eq!(escape_like("first_name"), "first\\_name");
        assert_eq!(escape_like("visa"), "visa");
    }

    /// The order matters: escaping the backslash after the wildcards would
    /// escape the escapes.
    #[test]
    fn a_backslash_is_escaped_before_the_wildcards_are_added() {
        assert_eq!(escape_like("a\\b"), "a\\\\b");
        assert_eq!(escape_like("50\\%"), "50\\\\\\%");
    }
}
