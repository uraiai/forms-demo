// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Files attached to a `file` question.
//!
//! Two halves, and they are scoped differently on purpose:
//!
//! * the participant half takes the `submission_id` off a verified session, so
//!   nothing in the request names the submission a file belongs to;
//! * the team half takes an `&OrgId` like the rest of `repo`, so a download
//!   cannot cross a tenant.
//!
//! Neither half ever accepts a storage key from a caller. Keys are generated
//! here, from ids, which is what makes "name any object in the bucket"
//! impossible rather than merely unlikely.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::OrgId;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Attachment {
    pub id: Uuid,
    pub field_id: String,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub uploaded_at: DateTime<Utc>,
}

/// Where an attachment's bytes live.
///
/// Built from ids alone, with the sanitised filename as the last segment purely
/// so a person browsing the bucket can tell what they are looking at. The
/// attachment's own uuid is the directory above it, so two files of the same
/// name never collide and no client-supplied text ever decides a path.
pub fn storage_key(
    org: &str,
    form_id: Uuid,
    submission_id: Uuid,
    attachment_id: Uuid,
    filename: &str,
) -> String {
    format!("orgs/{org}/forms/{form_id}/submissions/{submission_id}/{attachment_id}/{filename}")
}

// ---------------------------------------------------------------------------
// Participant side. Scoped by the submission on their session row.
// ---------------------------------------------------------------------------

/// What is to become of this file in the knowledge collection, decided by the
/// handler before it calls: `pending` to be pushed, `skipped` with a reason for
/// a type Urai cannot read, and `None` when the feature is off entirely.
///
/// NULL is a real state and the commonest one -- it means nobody ever
/// considered this file -- which is not the same as a decision to skip it.
pub struct Indexing<'a> {
    pub status: Option<&'a str>,
    pub reason: Option<&'a str>,
}

#[allow(clippy::too_many_arguments)]
pub async fn insert(
    db: &PgPool,
    submission_id: Uuid,
    form_id: Uuid,
    clerk_org_id: &str,
    field_id: &str,
    id: Uuid,
    storage_key: &str,
    filename: &str,
    content_type: &str,
    size_bytes: i64,
    checksum: &[u8],
    indexing: Indexing<'_>,
) -> sqlx::Result<Attachment> {
    sqlx::query_as!(
        Attachment,
        // The job is written in the same statement as the row rather than in a
        // second call. Between the two there would be a window in which the
        // file exists, says it is queued, and is queued nowhere -- a state
        // nothing would ever notice or fix.
        r#"WITH inserted AS (
             INSERT INTO attachments
               (id, submission_id, form_id, clerk_org_id, field_id,
                storage_key, filename, content_type, size_bytes, checksum,
                urai_status, urai_error)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             RETURNING id, field_id, filename, content_type, size_bytes, uploaded_at
           ), queued AS (
             INSERT INTO urai_jobs (kind, submission_id, attachment_id)
             SELECT 'upload_file', $2, $1 WHERE $11::text = 'pending'
           )
           SELECT id, field_id, filename, content_type, size_bytes, uploaded_at
           FROM inserted"#,
        id,
        submission_id,
        form_id,
        clerk_org_id,
        field_id,
        storage_key,
        filename,
        content_type,
        size_bytes,
        checksum,
        indexing.status,
        indexing.reason
    )
    .fetch_one(db)
    .await
}

/// How many files this question already holds, which is what `max_files` is
/// enforced against -- storage, not whatever the client believes it has.
pub async fn count_for_field(
    db: &PgPool,
    submission_id: Uuid,
    field_id: &str,
) -> sqlx::Result<i64> {
    let count = sqlx::query_scalar!(
        r#"SELECT count(*) AS "count!" FROM attachments
           WHERE submission_id = $1 AND field_id = $2"#,
        submission_id,
        field_id
    )
    .fetch_one(db)
    .await?;

    Ok(count)
}

pub async fn list_for_submission(
    db: &PgPool,
    submission_id: Uuid,
) -> sqlx::Result<Vec<Attachment>> {
    sqlx::query_as!(
        Attachment,
        r#"SELECT id, field_id, filename, content_type, size_bytes, uploaded_at
           FROM attachments WHERE submission_id = $1
           ORDER BY uploaded_at"#,
        submission_id
    )
    .fetch_all(db)
    .await
}

/// One attachment of this submission, with the key needed to fetch its bytes.
pub async fn for_participant(
    db: &PgPool,
    submission_id: Uuid,
    attachment_id: Uuid,
) -> sqlx::Result<Option<(Attachment, String)>> {
    let row = sqlx::query!(
        r#"SELECT id, field_id, filename, content_type, size_bytes, uploaded_at, storage_key
           FROM attachments WHERE submission_id = $1 AND id = $2"#,
        submission_id,
        attachment_id
    )
    .fetch_optional(db)
    .await?;

    Ok(row.map(|r| {
        (
            Attachment {
                id: r.id,
                field_id: r.field_id,
                filename: r.filename,
                content_type: r.content_type,
                size_bytes: r.size_bytes,
                uploaded_at: r.uploaded_at,
            },
            r.storage_key,
        )
    }))
}

/// Removes the row and hands back the key, so the caller can delete the object
/// afterwards.
///
/// Row first, object second: a crash in between leaves an unreferenced object,
/// which costs storage. The other order leaves a row pointing at nothing, which
/// costs a broken download.
pub async fn delete_for_participant(
    db: &PgPool,
    submission_id: Uuid,
    attachment_id: Uuid,
) -> sqlx::Result<Option<(String, String)>> {
    let row = sqlx::query!(
        // Same reasoning as `insert`: the tombstone is written with the delete,
        // because after it the document id is gone and nothing could ever
        // discover that a document in Urai has no file here any more.
        r#"WITH deleted AS (
             DELETE FROM attachments
             WHERE submission_id = $1 AND id = $2
             RETURNING storage_key, field_id, urai_document_id
           ), queued AS (
             INSERT INTO urai_jobs (kind, urai_id)
             SELECT 'delete_document', urai_document_id
             FROM deleted WHERE urai_document_id IS NOT NULL
           )
           SELECT storage_key, field_id FROM deleted"#,
        submission_id,
        attachment_id
    )
    .fetch_optional(db)
    .await?;

    Ok(row.map(|r| (r.storage_key, r.field_id)))
}

/// Every attachment this submission owns, as `(id, field_id)`.
///
/// Submit checks its file answers against this: without it, a participant could
/// name any uuid at all and have it stored as their answer.
pub async fn owned_ids(db: &PgPool, submission_id: Uuid) -> sqlx::Result<Vec<(Uuid, String)>> {
    let rows = sqlx::query!(
        "SELECT id, field_id FROM attachments WHERE submission_id = $1",
        submission_id
    )
    .fetch_all(db)
    .await?;

    Ok(rows.into_iter().map(|r| (r.id, r.field_id)).collect())
}

/// Adds an attachment to the draft's answer for its question, in one statement.
///
/// The upload endpoint owns this rather than leaving it to the client's next
/// autosave: an uploaded file that no answer references is invisible to the
/// person who uploaded it, and would be silently dropped at submit. Doing it as
/// a single `UPDATE` means there is no read-modify-write to lose a race with.
///
/// Returns the question's new answer, which the client puts straight into its
/// state so its next autosave carries the same value.
pub async fn attach_to_draft(
    db: &PgPool,
    submission_id: Uuid,
    field_id: &str,
    attachment_id: Uuid,
) -> sqlx::Result<Option<serde_json::Value>> {
    sqlx::query_scalar!(
        r#"UPDATE submissions
           SET answers = jsonb_set(
                 answers,
                 ARRAY[$2::text],
                 jsonb_build_object(
                   'type', 'file',
                   'value', coalesce(answers -> $2 -> 'value', '[]'::jsonb)
                            || to_jsonb($3::text)
                 ),
                 true
               ),
               last_saved_at = now()
           WHERE id = $1
           RETURNING answers -> $2 AS answer"#,
        submission_id,
        field_id,
        attachment_id.to_string()
    )
    .fetch_optional(db)
    .await
    .map(|row| row.flatten())
}

/// Removes an attachment from the draft's answer.
///
/// An answer left with no files loses its key entirely rather than keeping an
/// empty list: a skip is an absence everywhere else in this system, and a file
/// question with nothing attached is a skip.
pub async fn detach_from_draft(
    db: &PgPool,
    submission_id: Uuid,
    field_id: &str,
    attachment_id: Uuid,
) -> sqlx::Result<Option<serde_json::Value>> {
    sqlx::query_scalar!(
        r#"UPDATE submissions
           SET answers = CASE
                 WHEN jsonb_array_length(
                        coalesce(answers -> $2 -> 'value', '[]'::jsonb) - $3::text
                      ) = 0
                   THEN answers - $2::text
                 ELSE jsonb_set(
                        answers,
                        ARRAY[$2::text],
                        jsonb_build_object(
                          'type', 'file',
                          'value', coalesce(answers -> $2 -> 'value', '[]'::jsonb) - $3::text
                        ),
                        true
                      )
               END,
               last_saved_at = now()
           WHERE id = $1
           RETURNING answers -> $2 AS answer"#,
        submission_id,
        field_id,
        attachment_id.to_string()
    )
    .fetch_optional(db)
    .await
    .map(|row| row.flatten())
}

// ---------------------------------------------------------------------------
// Team side. Scoped by `&OrgId`, like the rest of `repo`.
// ---------------------------------------------------------------------------

/// Attachment metadata for a page of submissions, so the responses table can
/// show filenames instead of the uuids a file answer actually stores.
pub async fn for_submissions(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    submission_ids: &[Uuid],
) -> sqlx::Result<Vec<Attachment>> {
    sqlx::query_as!(
        Attachment,
        r#"SELECT id, field_id, filename, content_type, size_bytes, uploaded_at
           FROM attachments
           WHERE clerk_org_id = $1 AND form_id = $2 AND submission_id = ANY($3)
           ORDER BY uploaded_at"#,
        org.as_str(),
        form_id,
        submission_ids
    )
    .fetch_all(db)
    .await
}

/// One attachment, for a team-side download. Another org's id is absent, not
/// forbidden.
pub async fn for_team(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    submission_id: Uuid,
    attachment_id: Uuid,
) -> sqlx::Result<Option<(Attachment, String)>> {
    let row = sqlx::query!(
        r#"SELECT id, field_id, filename, content_type, size_bytes, uploaded_at, storage_key
           FROM attachments
           WHERE clerk_org_id = $1 AND form_id = $2
             AND submission_id = $3 AND id = $4"#,
        org.as_str(),
        form_id,
        submission_id,
        attachment_id
    )
    .fetch_optional(db)
    .await?;

    Ok(row.map(|r| {
        (
            Attachment {
                id: r.id,
                field_id: r.field_id,
                filename: r.filename,
                content_type: r.content_type,
                size_bytes: r.size_bytes,
                uploaded_at: r.uploaded_at,
            },
            r.storage_key,
        )
    }))
}
