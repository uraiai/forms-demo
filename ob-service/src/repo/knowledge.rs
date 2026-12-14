// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The knowledge outbox, and the columns that record what reached Urai.
//!
//! Indexing is not part of the transaction that accepts a file. A participant's
//! upload must not wait on a Urai round-trip and must not fail because Urai is
//! down: their file is safe the moment the object and the row are written, and
//! being searchable is a consequence of that rather than a condition of it.
//!
//! So handlers write jobs and [`crate::worker`] drains them. Almost nothing
//! here is scoped by `&OrgId`, unlike the rest of `repo`, because almost none
//! of it serves a request -- every function is called either by a handler that
//! has already resolved its own scope, or by the worker, which acts for no
//! tenant and is given ids rather than asked to find them.
//!
//! [`submissions_by_document`] is the exception, and it is scoped, because it
//! is the one function here that answers a request with rows chosen by ids
//! Urai handed us rather than ids we looked up.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::OrgId;
use crate::domain::responses::VersionField;
use crate::domain::schema::Choice;

/// One unit of work. `kind` decides which of the optional columns is set;
/// they are not an enum in the database because a job outlives its row and
/// therefore cannot have a foreign key to lean on.
#[derive(Debug, Clone)]
pub struct Job {
    pub id: Uuid,
    pub kind: String,
    pub submission_id: Option<Uuid>,
    pub attachment_id: Option<Uuid>,
    pub urai_id: Option<Uuid>,
    pub attempts: i32,
}

/// Takes the oldest due job and leases it.
///
/// The lease *is* the next attempt time: a worker that dies mid-job leaves a row
/// that becomes due again by itself, with no reaper to write. `SKIP LOCKED`
/// costs nothing with one worker and is what makes a second one safe to add.
pub async fn claim_next(db: &PgPool, lease_secs: i64) -> sqlx::Result<Option<Job>> {
    sqlx::query_as!(
        Job,
        r#"UPDATE urai_jobs SET
             attempts = attempts + 1,
             next_attempt_at = now() + make_interval(secs => $1::double precision)
           WHERE id = (
             SELECT id FROM urai_jobs
             WHERE next_attempt_at <= now()
             -- Creation order within a due batch, so an upload stays ahead of
             -- the delete that follows it.
             ORDER BY next_attempt_at, created_at
             LIMIT 1
             FOR UPDATE SKIP LOCKED
           )
           RETURNING id, kind, submission_id, attachment_id, urai_id, attempts"#,
        lease_secs as f64
    )
    .fetch_optional(db)
    .await
}

pub async fn enqueue(
    db: &PgPool,
    kind: &str,
    submission_id: Option<Uuid>,
    attachment_id: Option<Uuid>,
    urai_id: Option<Uuid>,
) -> sqlx::Result<()> {
    sqlx::query!(
        "INSERT INTO urai_jobs (kind, submission_id, attachment_id, urai_id)
         VALUES ($1, $2, $3, $4)",
        kind,
        submission_id,
        attachment_id,
        urai_id
    )
    .execute(db)
    .await
    .map(|_| ())
}

/// The job is done, or will never succeed. Either way it stops existing --
/// what went wrong is recorded on the row it was about, where somebody looking
/// at that response can see it, not in a queue nobody reads.
pub async fn done(db: &PgPool, job_id: Uuid) -> sqlx::Result<()> {
    sqlx::query!("DELETE FROM urai_jobs WHERE id = $1", job_id)
        .execute(db)
        .await
        .map(|_| ())
}

/// Try again later, on a doubling backoff.
pub async fn retry_after(db: &PgPool, job_id: Uuid, secs: i64, error: &str) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE urai_jobs SET
           next_attempt_at = now() + make_interval(secs => $2::double precision),
           last_error = $3
         WHERE id = $1",
        job_id,
        secs as f64,
        error
    )
    .execute(db)
    .await
    .map(|_| ())
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

/// What the worker needs to name a collection and tag its documents.
#[derive(Debug, Clone)]
pub struct SubmissionContext {
    pub clerk_org_id: String,
    pub form_id: Uuid,
    pub form_title: String,
    pub email: String,
    pub collection_id: Option<Uuid>,
}

pub async fn submission_context(
    db: &PgPool,
    submission_id: Uuid,
) -> sqlx::Result<Option<SubmissionContext>> {
    sqlx::query_as!(
        SubmissionContext,
        r#"SELECT s.clerk_org_id, s.form_id, f.title AS form_title,
                  i.email, f.urai_collection_id AS collection_id
           FROM submissions s
           JOIN forms f ON f.id = s.form_id
           JOIN invitations i ON i.id = s.invitation_id
           WHERE s.id = $1"#,
        submission_id
    )
    .fetch_optional(db)
    .await
}

/// One indexed response, found by a document that belongs to it.
#[derive(Debug, Clone)]
pub struct SearchSubject {
    pub document_id: Uuid,
    pub submission_id: Uuid,
    pub form_id: Uuid,
    pub form_title: String,
    pub email: String,
    pub status: String,
    pub submitted_at: Option<DateTime<Utc>>,
    pub archived: bool,
}

/// The form a response belongs to, if this organization owns the response.
///
/// `None` for a submission in another organization, exactly as for one that
/// never existed: search must not confirm that an id names something real
/// elsewhere. The caller turns this into the `submission:` tag it searches
/// with, so a `None` here is the difference between scoping a search to
/// somebody else's response and refusing to run it.
pub async fn form_of_submission(
    db: &PgPool,
    org: &OrgId,
    submission_id: Uuid,
) -> sqlx::Result<Option<Uuid>> {
    sqlx::query_scalar!(
        r#"SELECT form_id FROM submissions
           WHERE clerk_org_id = $1 AND id = $2"#,
        org.as_str(),
        submission_id
    )
    .fetch_optional(db)
    .await
}

/// Turns Urai document ids back into responses **this organization owns**.
///
/// This is the authorization step for search, and it is the only one that is
/// load-bearing. A tag filter narrows a search but does not prove anything
/// about who owns a hit; the caller drops every hit that this does not resolve.
///
/// Keyed on the document rather than on its collection, which is what the
/// per-submission shape allowed. A collection now holds a whole form, so it
/// identifies the form and not the person -- and the answer this has to give is
/// *which response*, since that is what the caller is shown. Both tables that
/// record a Urai document id are read, because a hit is either somebody's
/// answers or one of their files.
///
/// Unlike the rest of this module the query *is* scoped by `&OrgId`, because
/// unlike the rest of this module it serves a request. `document_ids` come from
/// Urai's response rather than from us, so they are untrusted input and are
/// treated as such -- the `clerk_org_id` predicate is what makes an id somebody
/// guessed useless.
pub async fn submissions_by_document(
    db: &PgPool,
    org: &OrgId,
    document_ids: &[Uuid],
) -> sqlx::Result<Vec<SearchSubject>> {
    sqlx::query_as!(
        SearchSubject,
        r#"WITH owned AS (
             SELECT s.urai_answers_document_id AS document_id, s.id AS submission_id
             FROM submissions s
             WHERE s.clerk_org_id = $1
               AND s.urai_answers_document_id = ANY($2)
             UNION ALL
             SELECT a.urai_document_id AS document_id, a.submission_id
             FROM attachments a
             WHERE a.clerk_org_id = $1
               AND a.urai_document_id = ANY($2)
           )
           SELECT o.document_id      AS "document_id!",
                  o.submission_id    AS "submission_id!",
                  s.form_id,
                  f.title            AS form_title,
                  i.email,
                  s.status,
                  s.submitted_at,
                  (f.archived_at IS NOT NULL) AS "archived!"
           FROM owned o
           JOIN submissions s ON s.id = o.submission_id
           JOIN forms f ON f.id = s.form_id AND f.clerk_org_id = s.clerk_org_id
           JOIN invitations i ON i.id = s.invitation_id
           WHERE s.clerk_org_id = $1"#,
        org.as_str(),
        document_ids
    )
    .fetch_all(db)
    .await
}

/// Records the collection we just created, and hands back whichever id won.
///
/// The `IS NULL` guard is what makes a second concurrent creator harmless: it
/// keeps the first id, and the caller deletes the collection it created and
/// lost with. Today there is one worker and the race cannot happen; the guard
/// costs nothing and is what makes a second worker a configuration change
/// rather than a correctness one.
pub async fn claim_collection(
    db: &PgPool,
    form_id: Uuid,
    collection_id: Uuid,
) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        r#"UPDATE forms
           SET urai_collection_id = coalesce(urai_collection_id, $2)
           WHERE id = $1
           RETURNING urai_collection_id AS "id!""#,
        form_id,
        collection_id
    )
    .fetch_one(db)
    .await
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

/// One attachment, as the worker needs it: enough to fetch the bytes and to
/// tag the document.
#[derive(Debug, Clone)]
pub struct AttachmentJob {
    pub submission_id: Uuid,
    pub clerk_org_id: String,
    pub form_id: Uuid,
    pub field_id: String,
    pub filename: String,
    pub content_type: String,
    pub storage_key: String,
}

/// `None` when the attachment has been deleted since the job was written --
/// which is the ordinary outcome of somebody attaching a file and removing it
/// again before the worker got to it, and is not an error.
pub async fn attachment_for_job(
    db: &PgPool,
    attachment_id: Uuid,
) -> sqlx::Result<Option<AttachmentJob>> {
    sqlx::query_as!(
        AttachmentJob,
        r#"SELECT submission_id, clerk_org_id, form_id, field_id,
                  filename, content_type, storage_key
           FROM attachments WHERE id = $1"#,
        attachment_id
    )
    .fetch_optional(db)
    .await
}

pub async fn mark_attachment(
    db: &PgPool,
    attachment_id: Uuid,
    status: &str,
    document_id: Option<Uuid>,
    error: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE attachments
         SET urai_status = $2, urai_document_id = $3, urai_error = $4
         WHERE id = $1",
        attachment_id,
        status,
        document_id,
        error
    )
    .execute(db)
    .await
    .map(|_| ())
}

// ---------------------------------------------------------------------------
// The answers document
// ---------------------------------------------------------------------------

/// The submission's own row, for rendering it to Markdown.
#[derive(Debug, Clone)]
pub struct AnswersInput {
    pub form_version_id: Uuid,
    pub version: i32,
    pub answers: serde_json::Value,
    pub hidden_fields: Vec<String>,
    pub submitted_at: Option<DateTime<Utc>>,
    /// The Markdown document already in the collection, to be deleted before
    /// its replacement is pushed. Urai never de-duplicates text.
    pub previous_document_id: Option<Uuid>,
}

pub async fn answers_input(db: &PgPool, submission_id: Uuid) -> sqlx::Result<Option<AnswersInput>> {
    sqlx::query_as!(
        AnswersInput,
        r#"SELECT s.form_version_id, v.version, s.answers, s.hidden_fields,
                  s.submitted_at,
                  s.urai_answers_document_id AS previous_document_id
           FROM submissions s
           JOIN form_versions v ON v.id = s.form_version_id
           WHERE s.id = $1"#,
        submission_id
    )
    .fetch_optional(db)
    .await
}

pub async fn set_answers_document(
    db: &PgPool,
    submission_id: Uuid,
    document_id: Option<Uuid>,
) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE submissions SET urai_answers_document_id = $2 WHERE id = $1",
        submission_id,
        document_id
    )
    .execute(db)
    .await
    .map(|_| ())
}

/// The fields of one version, in the order they were presented.
///
/// The team-side twin of this takes an `&OrgId` and reads every version of a
/// form, because the responses table merges them. The worker wants exactly one
/// version -- the one that respondent was served -- and has no org to scope by.
pub async fn version_fields(db: &PgPool, form_version_id: Uuid) -> sqlx::Result<Vec<VersionField>> {
    let rows = sqlx::query!(
        r#"SELECT fvf.form_version_id, fv.version, fvf.field_id, fvf.label,
                  fvf.field_type, fvf.required, fvf.section_position,
                  fvf.field_position, fvf.options
           FROM form_version_fields fvf
           JOIN form_versions fv ON fv.id = fvf.form_version_id
           WHERE fvf.form_version_id = $1
           ORDER BY fvf.section_position, fvf.field_position"#,
        form_version_id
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
            options: r
                .options
                .and_then(|o| serde_json::from_value::<Vec<Choice>>(o).ok())
                .unwrap_or_default(),
        })
        .collect())
}

// ---------------------------------------------------------------------------
// The team side
// ---------------------------------------------------------------------------

/// What the response page needs: the collection to mount its chat against, the
/// folder that narrows it to this response, and what actually reached them.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ResponseKnowledge {
    /// The **form's** collection. `None` until the first document of any
    /// response to this form is pushed, which is also the signal that there is
    /// nothing for a chat to read yet.
    ///
    /// Reported so the page can tell "nothing indexed" from "no Urai here". It
    /// is deliberately **not** mounted on the response chat: a collection holds
    /// a whole form, and the tools that reach one are scoped by arguments a
    /// model has to remember to pass. It does not.
    pub collection_id: Option<Uuid>,
    pub answers_indexed: bool,
    pub documents: Vec<DocumentStatus>,
}

/// One attachment's standing in the collection.
///
/// `skipped` is on this list deliberately. A reviewer who assumes the chat has
/// read every file is worse off than one who can see that the site photo was
/// never sent, so the page shows what did *not* get indexed as plainly as what
/// did.
#[derive(Debug, Clone, serde::Serialize)]
pub struct DocumentStatus {
    pub attachment_id: Uuid,
    pub filename: String,
    /// `pending`, `ready`, `skipped` or `failed`.
    pub status: String,
    pub error: Option<String>,
}

/// Org-scoped, like the rest of the team side: another organization's
/// submission is absent, not forbidden.
pub async fn for_response(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    submission_id: Uuid,
) -> sqlx::Result<Option<ResponseKnowledge>> {
    let Some(row) = sqlx::query!(
        r#"SELECT f.urai_collection_id, s.urai_answers_document_id
           FROM submissions s
           JOIN forms f ON f.id = s.form_id AND f.clerk_org_id = s.clerk_org_id
           WHERE s.clerk_org_id = $1 AND s.form_id = $2 AND s.id = $3"#,
        org.as_str(),
        form_id,
        submission_id
    )
    .fetch_optional(db)
    .await?
    else {
        return Ok(None);
    };

    // Only files somebody looked at. A NULL status means the upload predates
    // this feature or happened while it was off, and reporting those as
    // anything would be inventing a decision nobody made.
    let documents = sqlx::query_as!(
        DocumentStatus,
        r#"SELECT id AS attachment_id, filename,
                  urai_status AS "status!", urai_error AS error
           FROM attachments
           WHERE clerk_org_id = $1 AND form_id = $2 AND submission_id = $3
             AND urai_status IS NOT NULL
           ORDER BY uploaded_at"#,
        org.as_str(),
        form_id,
        submission_id
    )
    .fetch_all(db)
    .await?;

    Ok(Some(ResponseKnowledge {
        collection_id: row.urai_collection_id,
        answers_indexed: row.urai_answers_document_id.is_some(),
        documents,
    }))
}
