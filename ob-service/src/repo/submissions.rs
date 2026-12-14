// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Reading what participants answered.
//!
//! Team-side and therefore `OrgId`-scoped like the rest of this module tree: a
//! submission belonging to another org is *absent*, never forbidden.
//!
//! Both storage shapes are read here, and which one depends on the question
//! being asked. Submitted answers come from `submission_answers`, because that
//! is what the analytics counts; per-question drop-off is the one analysis that
//! reads the draft jsonb, because it is about people who did not finish.

use chrono::{DateTime, NaiveDate, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::OrgId;
use crate::domain::responses::{StoredAnswer, VersionField};
use crate::domain::schema::Choice;

/// One submission's own row, with the draft jsonb still unparsed.
#[derive(Debug, Clone)]
pub struct SubmissionRow {
    pub id: Uuid,
    pub email: String,
    /// A revoked invitation keeps its submission, so the list can explain why
    /// someone stopped rather than dropping them silently.
    pub invitation_status: String,
    pub status: String,
    pub form_version_id: Uuid,
    pub version: i32,
    pub first_opened_at: Option<DateTime<Utc>>,
    pub last_saved_at: Option<DateTime<Utc>>,
    pub submitted_at: Option<DateTime<Utc>>,
    /// The draft. Authoritative only while `status` is `in_progress`.
    pub answers: serde_json::Value,
    /// Questions conditional logic did not ask this respondent. Empty for a
    /// version with no conditions, which is why old rows need no backfill.
    pub hidden_fields: Vec<String>,
}

/// Every field of every version of this form.
///
/// All versions, not just the published one: a submission validates against the
/// version it was served, so rendering an older respondent's answers needs that
/// version's labels and options too.
pub async fn version_fields(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<VersionField>> {
    let rows = sqlx::query!(
        r#"SELECT fvf.form_version_id, fv.version, fvf.field_id, fvf.label,
                  fvf.field_type, fvf.required, fvf.section_position,
                  fvf.field_position, fvf.options
           FROM form_version_fields fvf
           JOIN form_versions fv ON fv.id = fvf.form_version_id
           WHERE fvf.clerk_org_id = $1 AND fvf.form_id = $2
           ORDER BY fv.version, fvf.section_position, fvf.field_position"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| VersionField {
            form_version_id: r.form_version_id,
            version: r.version,
            field_id: r.field_id,
            label: r.label,
            field_type: r.field_type,
            required: r.required,
            section_position: r.section_position,
            field_position: r.field_position,
            // A malformed options blob would be a publish-time bug; treat it as
            // no options rather than failing the whole page.
            options: r
                .options
                .and_then(|o| serde_json::from_value::<Vec<Choice>>(o).ok())
                .unwrap_or_default(),
        })
        .collect())
}

/// Submissions for one form, newest activity first.
///
/// `limit` of `None` means every row -- Postgres reads `LIMIT NULL` as no limit
/// -- which is what the CSV export wants and what the table never asks for.
pub async fn list(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    status: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> sqlx::Result<Vec<SubmissionRow>> {
    sqlx::query_as!(
        SubmissionRow,
        r#"SELECT s.id, i.email, i.status AS invitation_status, s.status,
                  s.form_version_id, fv.version,
                  s.first_opened_at, s.last_saved_at, s.submitted_at, s.answers, s.hidden_fields
           FROM submissions s
           JOIN invitations   i  ON i.id = s.invitation_id
           JOIN form_versions fv ON fv.id = s.form_version_id
           WHERE s.clerk_org_id = $1
             AND s.form_id = $2
             AND ($3::text IS NULL OR s.status = $3)
           ORDER BY coalesce(s.submitted_at, s.last_saved_at, s.first_opened_at,
                             s.created_at) DESC
           LIMIT $4 OFFSET $5"#,
        org.as_str(),
        form_id,
        status,
        limit,
        offset
    )
    .fetch_all(db)
    .await
}

/// One submission. Scoped, so another org's id is simply not found.
pub async fn get(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    submission_id: Uuid,
) -> sqlx::Result<Option<SubmissionRow>> {
    sqlx::query_as!(
        SubmissionRow,
        r#"SELECT s.id, i.email, i.status AS invitation_status, s.status,
                  s.form_version_id, fv.version,
                  s.first_opened_at, s.last_saved_at, s.submitted_at, s.answers, s.hidden_fields
           FROM submissions s
           JOIN invitations   i  ON i.id = s.invitation_id
           JOIN form_versions fv ON fv.id = s.form_version_id
           WHERE s.clerk_org_id = $1 AND s.form_id = $2 AND s.id = $3"#,
        org.as_str(),
        form_id,
        submission_id
    )
    .fetch_optional(db)
    .await
}

/// The exploded answers of the given submissions, in one round trip.
///
/// Scoped by org *and* form as well as by id: the denormalized columns on
/// `submission_answers` are there precisely so this needs no join back.
pub async fn answer_rows(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    submission_ids: &[Uuid],
) -> sqlx::Result<Vec<StoredAnswer>> {
    let rows = sqlx::query!(
        r#"SELECT submission_id, field_id, field_type, ordinal,
                  value_text, value_num::float8 AS value_num,
                  value_bool, value_date, value_attachment_id
           FROM submission_answers
           WHERE clerk_org_id = $1 AND form_id = $2 AND submission_id = ANY($3)
           ORDER BY submission_id, field_id, ordinal"#,
        org.as_str(),
        form_id,
        submission_ids
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| StoredAnswer {
            submission_id: r.submission_id,
            field_id: r.field_id,
            field_type: r.field_type,
            ordinal: r.ordinal,
            value_text: r.value_text,
            value_num: r.value_num,
            value_bool: r.value_bool,
            value_date: r.value_date,
            value_attachment_id: r.value_attachment_id,
        })
        .collect())
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct StatusCounts {
    pub total: i64,
    pub submitted: i64,
    pub in_progress: i64,
}

pub async fn status_counts(db: &PgPool, org: &OrgId, form_id: Uuid) -> sqlx::Result<StatusCounts> {
    let row = sqlx::query!(
        r#"SELECT count(*) AS "total!",
                  count(*) FILTER (WHERE status = 'submitted')   AS "submitted!",
                  count(*) FILTER (WHERE status = 'in_progress') AS "in_progress!"
           FROM submissions
           WHERE clerk_org_id = $1 AND form_id = $2"#,
        org.as_str(),
        form_id
    )
    .fetch_one(db)
    .await?;

    Ok(StatusCounts {
        total: row.total,
        submitted: row.submitted,
        in_progress: row.in_progress,
    })
}

/// Submitted counts for a set of forms, for the index page. One query rather
/// than one per form.
pub async fn submitted_counts_by_form(
    db: &PgPool,
    org: &OrgId,
) -> sqlx::Result<Vec<(Uuid, i64, i64)>> {
    let rows = sqlx::query!(
        r#"SELECT form_id,
                  count(*) FILTER (WHERE status = 'submitted')   AS "submitted!",
                  count(*) FILTER (WHERE status = 'in_progress') AS "in_progress!"
           FROM submissions
           WHERE clerk_org_id = $1
           GROUP BY form_id"#,
        org.as_str()
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.form_id, r.submitted, r.in_progress))
        .collect())
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct Funnel {
    pub invited: i64,
    pub opened: i64,
    pub started: i64,
    pub submitted: i64,
}

/// Invited → opened the email → started filling → submitted.
///
/// The `revoked` filter is repeated on **every** stage, not just the first.
/// Revoking someone who had already opened otherwise makes `opened` exceed
/// `invited`, which reads as a bug in the funnel rather than in the query.
pub async fn funnel(db: &PgPool, org: &OrgId, form_id: Uuid) -> sqlx::Result<Funnel> {
    let row = sqlx::query!(
        r#"SELECT
             count(*) FILTER (WHERE i.status <> 'revoked')          AS "invited!",
             count(*) FILTER (WHERE i.status <> 'revoked'
                                AND i.opened_at IS NOT NULL)        AS "opened!",
             count(*) FILTER (WHERE i.status <> 'revoked'
                                AND s.first_opened_at IS NOT NULL)  AS "started!",
             count(*) FILTER (WHERE i.status <> 'revoked'
                                AND s.status = 'submitted')         AS "submitted!"
           FROM invitations i
           LEFT JOIN submissions s ON s.invitation_id = i.id
           WHERE i.clerk_org_id = $1 AND i.form_id = $2"#,
        org.as_str(),
        form_id
    )
    .fetch_one(db)
    .await?;

    Ok(Funnel {
        invited: row.invited,
        opened: row.opened,
        started: row.started,
        submitted: row.submitted,
    })
}

/// How many submitted responses answered each question, and how many were even
/// asked it.
///
/// `reached` is not `count(*)`: conditional logic makes "was this person asked"
/// a property of the *submission*, not of the version, so a question hidden for
/// most respondents would otherwise read as everyone ignoring it.
///
/// `count(DISTINCT s.id)` on both, because a multi-select writes several
/// `submission_answers` rows and the left join would multiply them.
pub async fn answered_counts(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<(String, i64, i64)>> {
    let rows = sqlx::query!(
        r#"SELECT fvf.field_id,
                  count(DISTINCT s.id) FILTER (WHERE sa.submission_id IS NOT NULL)
                    AS "answered!",
                  count(DISTINCT s.id) FILTER (
                      WHERE NOT (fvf.field_id = ANY (s.hidden_fields))
                  ) AS "reached!"
           FROM submissions s
           JOIN form_version_fields fvf
             ON fvf.form_version_id = s.form_version_id
           LEFT JOIN submission_answers sa
             ON sa.submission_id = s.id AND sa.field_id = fvf.field_id
           WHERE s.clerk_org_id = $1 AND s.form_id = $2 AND s.status = 'submitted'
           GROUP BY fvf.field_id"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.field_id, r.answered, r.reached))
        .collect())
}

/// Choice counts, grouped by **option id** and never by label: renaming an
/// option is the same option, and grouping by label would split one bar in two.
/// The label is attached afterwards, from the merged column options.
pub async fn choice_counts(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<(String, String, i64)>> {
    let rows = sqlx::query!(
        r#"SELECT field_id, value_text AS "option_id!", count(*) AS "n!"
           FROM submission_answers
           WHERE clerk_org_id = $1 AND form_id = $2
             AND field_type IN ('single_select', 'multi_select')
             AND value_text IS NOT NULL
           GROUP BY field_id, value_text
           ORDER BY field_id, count(*) DESC, value_text"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.field_id, r.option_id, r.n))
        .collect())
}

pub async fn checkbox_counts(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<(String, bool, i64)>> {
    let rows = sqlx::query!(
        r#"SELECT field_id, value_bool AS "value!", count(*) AS "n!"
           FROM submission_answers
           WHERE clerk_org_id = $1 AND form_id = $2
             AND field_type = 'checkbox' AND value_bool IS NOT NULL
           GROUP BY field_id, value_bool
           -- Yes before No: a checkbox reads as "how many ticked it".
           ORDER BY field_id, value_bool DESC"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.field_id, r.value, r.n))
        .collect())
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct NumericSummary {
    pub n: i64,
    pub min: f64,
    pub max: f64,
    pub avg: f64,
    pub median: f64,
}

pub async fn numeric_summaries(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<(String, NumericSummary)>> {
    let rows = sqlx::query!(
        r#"SELECT field_id,
                  count(*)                  AS "n!",
                  min(value_num)::float8    AS min,
                  max(value_num)::float8    AS max,
                  avg(value_num)::float8    AS avg,
                  (percentile_cont(0.5) WITHIN GROUP (ORDER BY value_num))::float8
                                            AS median
           FROM submission_answers
           WHERE clerk_org_id = $1 AND form_id = $2 AND field_type = 'number'
           GROUP BY field_id"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        // Every aggregate is non-null together or not at all, so one `let else`
        // covers a group with nothing summarisable in it.
        .filter_map(|r| {
            let (Some(min), Some(max), Some(avg), Some(median)) = (r.min, r.max, r.avg, r.median)
            else {
                return None;
            };
            Some((
                r.field_id,
                NumericSummary {
                    n: r.n,
                    min,
                    max,
                    avg,
                    median,
                },
            ))
        })
        .collect())
}

pub async fn date_ranges(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<(String, i64, NaiveDate, NaiveDate)>> {
    let rows = sqlx::query!(
        r#"SELECT field_id, count(*) AS "n!", min(value_date) AS min, max(value_date) AS max
           FROM submission_answers
           WHERE clerk_org_id = $1 AND form_id = $2 AND field_type = 'date'
           GROUP BY field_id"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .filter_map(|r| Some((r.field_id, r.n, r.min?, r.max?)))
        .collect())
}

/// Per-question drop-off, over **drafts**.
///
/// The only analysis that reads `submissions.answers`, because it is about the
/// people who did not finish and so have no exploded rows. `answers ? field_id`
/// is the key-exists test the GIN index serves, which is why that index is
/// default `jsonb_ops`.
///
/// Revoked invitations are excluded here as they are in the funnel, so the two
/// denominators agree. Questions logic did not ask are excluded from **both**
/// terms: somebody who was never asked did not drop off.
pub async fn drop_off(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Vec<(String, i64, i64)>> {
    let rows = sqlx::query!(
        r#"SELECT fvf.field_id,
                  -- Both terms exclude the hidden. The draft is deliberately
                  -- not stripped, so a hidden-but-answered question would
                  -- otherwise count as answered while being excluded from
                  -- reached -- giving percentages over 100.
                  count(*) FILTER (
                      WHERE s.answers ? fvf.field_id
                        AND NOT (fvf.field_id = ANY (s.hidden_fields))
                  ) AS "answered!",
                  count(*) FILTER (
                      WHERE NOT (fvf.field_id = ANY (s.hidden_fields))
                  ) AS "reached!"
           FROM submissions s
           JOIN invitations i
             ON i.id = s.invitation_id AND i.status <> 'revoked'
           JOIN form_version_fields fvf
             ON fvf.form_version_id = s.form_version_id
           WHERE s.clerk_org_id = $1 AND s.form_id = $2
           GROUP BY fvf.field_id"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| (r.field_id, r.answered, r.reached))
        .collect())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RecentSubmission {
    pub id: Uuid,
    pub form_id: Uuid,
    pub form_title: String,
    pub email: String,
    pub submitted_at: DateTime<Utc>,
}

/// The latest submitted responses across the org, for the dashboard.
pub async fn recent(db: &PgPool, org: &OrgId, limit: i64) -> sqlx::Result<Vec<RecentSubmission>> {
    sqlx::query_as!(
        RecentSubmission,
        r#"SELECT s.id, s.form_id, f.title AS form_title, i.email,
                  s.submitted_at AS "submitted_at!"
           FROM submissions s
           JOIN forms       f ON f.id = s.form_id
           JOIN invitations i ON i.id = s.invitation_id
           WHERE s.clerk_org_id = $1 AND s.status = 'submitted'
           ORDER BY s.submitted_at DESC
           LIMIT $2"#,
        org.as_str(),
        limit
    )
    .fetch_all(db)
    .await
}

/// An assistant conversation the participant had about one submission.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SubmissionThread {
    pub thread_id: String,
    pub created_at: DateTime<Utc>,
}

/// The participant assistant's threads for one submission, oldest first -- the
/// order they were started in. Scoped like `get`, so another org's submission
/// has none.
pub async fn threads(
    db: &PgPool,
    org: &OrgId,
    submission_id: Uuid,
) -> sqlx::Result<Vec<SubmissionThread>> {
    sqlx::query_as!(
        SubmissionThread,
        r#"SELECT thread_id, created_at
           FROM submission_threads
           WHERE clerk_org_id = $1 AND submission_id = $2
           ORDER BY created_at, thread_id"#,
        org.as_str(),
        submission_id
    )
    .fetch_all(db)
    .await
}
