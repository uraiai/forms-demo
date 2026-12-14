// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::ids::{ClerkUserId, OrgId};
use crate::domain::schema::FormSchema;

/// A form's own row. Every query in this module takes an `&OrgId` that only the
/// auth extractors can mint, so a lookup cannot escape its tenant.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Form {
    pub id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub status: String,
    pub opens_at: Option<DateTime<Utc>>,
    pub closes_at: Option<DateTime<Utc>>,
    pub published_version_id: Option<Uuid>,
    /// The board this form feeds, if any. At most one: see the composite FK on
    /// `project_cards`, which is what stops a detach stranding live cards.
    pub project_id: Option<Uuid>,
    pub archived_at: Option<DateTime<Utc>>,
    pub created_by_clerk_user_id: String,
    /// Anyone with the join link may ask for an invitation to their own address.
    pub is_public: bool,
    /// Whether participants get the assistant beside the form. Narrows the
    /// deployment's setting; it cannot turn on an assistant that is not there.
    pub participant_assistant: bool,
    /// The palette the participant pages are drawn in. Text here because the
    /// column's CHECK is the authority; writes go through [`ParticipantTheme`].
    pub participant_theme: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FormVersion {
    pub id: Uuid,
    pub version: i32,
    pub revision: i64,
    pub schema: serde_json::Value,
    pub published_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FormSummary {
    #[serde(flatten)]
    pub form: Form,
    pub draft_version: Option<i32>,
}

pub async fn list(
    db: &PgPool,
    org: &OrgId,
    include_archived: bool,
) -> sqlx::Result<Vec<FormSummary>> {
    let rows = sqlx::query!(
        r#"SELECT f.id, f.title, f.description, f.status, f.opens_at, f.closes_at,
                  f.published_version_id, f.project_id, f.archived_at, f.created_by_clerk_user_id,
                  f.is_public, f.participant_assistant, f.participant_theme,
                  f.created_at, f.updated_at,
                  d.version AS "draft_version?"
           FROM forms f
           LEFT JOIN form_versions d
             ON d.form_id = f.id AND d.published_at IS NULL
           WHERE f.clerk_org_id = $1
             AND ($2 OR f.archived_at IS NULL)
           ORDER BY f.updated_at DESC"#,
        org.as_str(),
        include_archived
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| FormSummary {
            form: Form {
                id: r.id,
                title: r.title,
                description: r.description,
                status: r.status,
                opens_at: r.opens_at,
                closes_at: r.closes_at,
                published_version_id: r.published_version_id,
                project_id: r.project_id,
                archived_at: r.archived_at,
                created_by_clerk_user_id: r.created_by_clerk_user_id,
                is_public: r.is_public,
                participant_assistant: r.participant_assistant,
                participant_theme: r.participant_theme,
                created_at: r.created_at,
                updated_at: r.updated_at,
            },
            draft_version: r.draft_version,
        })
        .collect())
}

/// A form outside the caller's org simply is not found -- 404, never 403, so
/// the response leaks nothing about whether the id exists.
pub async fn get(db: &PgPool, org: &OrgId, id: Uuid) -> sqlx::Result<Option<Form>> {
    sqlx::query_as!(
        Form,
        r#"SELECT id, title, description, status, opens_at, closes_at,
                  published_version_id, project_id, archived_at, created_by_clerk_user_id,
                  is_public, participant_assistant, participant_theme,
                  created_at, updated_at
           FROM forms WHERE clerk_org_id = $1 AND id = $2"#,
        org.as_str(),
        id
    )
    .fetch_optional(db)
    .await
}

/// Creating a form opens version 1 as its draft in the same transaction, so a
/// form is never briefly shapeless.
pub async fn create(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
    title: &str,
    schema: &FormSchema,
) -> sqlx::Result<(Form, FormVersion)> {
    let mut tx = db.begin().await?;

    let form = sqlx::query_as!(
        Form,
        r#"INSERT INTO forms (clerk_org_id, created_by_clerk_user_id, title)
           VALUES ($1, $2, $3)
           RETURNING id, title, description, status, opens_at, closes_at,
                     published_version_id, project_id, archived_at, created_by_clerk_user_id,
                  is_public, participant_assistant, participant_theme,
                     created_at, updated_at"#,
        org.as_str(),
        user.as_str(),
        title
    )
    .fetch_one(&mut *tx)
    .await?;

    let version = insert_version(&mut tx, org, form.id, 1, schema).await?;

    tx.commit().await?;
    Ok((form, version))
}

pub async fn get_version(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    version_id: Uuid,
) -> sqlx::Result<Option<FormVersion>> {
    sqlx::query_as!(
        FormVersion,
        r#"SELECT id, version, revision, schema, published_at
           FROM form_versions
           WHERE clerk_org_id = $1 AND form_id = $2 AND id = $3"#,
        org.as_str(),
        form_id,
        version_id
    )
    .fetch_optional(db)
    .await
}

pub async fn current_draft(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
) -> sqlx::Result<Option<FormVersion>> {
    sqlx::query_as!(
        FormVersion,
        r#"SELECT id, version, revision, schema, published_at
           FROM form_versions
           WHERE clerk_org_id = $1 AND form_id = $2 AND published_at IS NULL"#,
        org.as_str(),
        form_id
    )
    .fetch_optional(db)
    .await
}

async fn insert_version(
    tx: &mut Transaction<'_, Postgres>,
    org: &OrgId,
    form_id: Uuid,
    version: i32,
    schema: &FormSchema,
) -> sqlx::Result<FormVersion> {
    sqlx::query_as!(
        FormVersion,
        r#"INSERT INTO form_versions (form_id, clerk_org_id, version, schema)
           VALUES ($1, $2, $3, $4)
           RETURNING id, version, revision, schema, published_at"#,
        form_id,
        org.as_str(),
        version,
        serde_json::to_value(schema).expect("FormSchema always serializes")
    )
    .fetch_one(&mut **tx)
    .await
}

/// Number of non-archived forms visible to an org. Every member of a Clerk org
/// is a form owner, so org scope is the whole of the visibility rule.
pub async fn count_active(db: &PgPool, org: &OrgId) -> sqlx::Result<i64> {
    let count = sqlx::query_scalar!(
        r#"SELECT count(*) AS "count!" FROM forms
           WHERE clerk_org_id = $1 AND archived_at IS NULL"#,
        org.as_str()
    )
    .fetch_one(db)
    .await?;

    Ok(count)
}

/// Outcome of a draft save, so the handler can turn a lost race into a 409
/// rather than silently overwriting a colleague's edits.
pub enum DraftSave {
    Saved(FormVersion),
    Conflict { current_revision: i64 },
}

/// Saves the builder's whole document over the current draft.
///
/// If the form has no draft -- the normal state right after publishing, because
/// we open the next draft lazily rather than eagerly -- one is created at
/// version N+1 and `expected_revision` is ignored, since there is nothing yet to
/// conflict with.
pub async fn save_draft(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    schema: &FormSchema,
    expected_revision: Option<i64>,
) -> sqlx::Result<Option<DraftSave>> {
    let mut tx = db.begin().await?;

    // Lock the form row for the duration: two concurrent saves must not both
    // decide there is no draft and both try to open version N+1.
    let locked = sqlx::query_scalar!(
        "SELECT id FROM forms WHERE clerk_org_id = $1 AND id = $2 FOR UPDATE",
        org.as_str(),
        form_id
    )
    .fetch_optional(&mut *tx)
    .await?;

    if locked.is_none() {
        return Ok(None);
    }

    let document = serde_json::to_value(schema).expect("FormSchema always serializes");

    let existing = sqlx::query!(
        r#"SELECT id, revision FROM form_versions
           WHERE form_id = $1 AND published_at IS NULL"#,
        form_id
    )
    .fetch_optional(&mut *tx)
    .await?;

    let saved = match existing {
        Some(draft) => {
            if let Some(expected) = expected_revision
                && expected != draft.revision
            {
                return Ok(Some(DraftSave::Conflict {
                    current_revision: draft.revision,
                }));
            }

            sqlx::query_as!(
                FormVersion,
                r#"UPDATE form_versions
                   SET schema = $1, revision = revision + 1
                   WHERE id = $2
                   RETURNING id, version, revision, schema, published_at"#,
                document,
                draft.id
            )
            .fetch_one(&mut *tx)
            .await?
        }
        None => {
            let next = sqlx::query_scalar!(
                r#"SELECT coalesce(max(version), 0) + 1 AS "next!" FROM form_versions
                   WHERE form_id = $1"#,
                form_id
            )
            .fetch_one(&mut *tx)
            .await?;

            insert_version(&mut tx, org, form_id, next, schema).await?
        }
    };

    tx.commit().await?;
    Ok(Some(DraftSave::Saved(saved)))
}

/// Publishes the current draft: stamps it, projects its fields, and points the
/// form at it -- all in one transaction.
///
/// No next draft is opened here; the next save creates version N+1. Publish and
/// never touch it again is the common case, and an eager draft would leave every
/// such form carrying a phantom empty version the UI has to explain.
pub async fn publish_draft(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    schema: &FormSchema,
    draft_id: Uuid,
) -> sqlx::Result<FormVersion> {
    let mut tx = db.begin().await?;

    let published = sqlx::query_as!(
        FormVersion,
        r#"UPDATE form_versions
           SET published_at = now()
           WHERE id = $1 AND published_at IS NULL
           RETURNING id, version, revision, schema, published_at"#,
        draft_id
    )
    .fetch_one(&mut *tx)
    .await?;

    // Write-once projection. Immutability of the published row is what
    // guarantees this can never drift from `schema`.
    for (s, section) in schema.sections.iter().enumerate() {
        for (f, field) in section.fields.iter().enumerate() {
            // The projection is of *questions*: everything that reads it --
            // response columns, exports, analytics, the knowledge index -- is
            // listing things somebody answered. `field_position` keeps its
            // place in the section, so the gap a text block leaves only means
            // the order is still the document's.
            if !field.kind.is_question() {
                continue;
            }
            let options = field
                .kind
                .options()
                .map(|o| serde_json::to_value(o).expect("choices always serialize"));

            sqlx::query!(
                r#"INSERT INTO form_version_fields
                     (form_version_id, field_id, form_id, clerk_org_id, section_id,
                      section_position, field_position, label, field_type, required, options)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)"#,
                published.id,
                field.id,
                form_id,
                org.as_str(),
                section.id,
                s as i32,
                f as i32,
                field.label,
                field.kind.type_name(),
                field.required,
                options
            )
            .execute(&mut *tx)
            .await?;
        }
    }

    sqlx::query!(
        r#"UPDATE forms
           SET published_version_id = $1,
               status = CASE WHEN status = 'draft' THEN 'published' ELSE status END
           WHERE id = $2 AND clerk_org_id = $3"#,
        published.id,
        form_id,
        org.as_str()
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(published)
}

/// Fields that may be cleared as well as set.
///
/// `None` means "leave alone", `Some(None)` means "set to NULL". Plain
/// `coalesce` cannot express the difference, which would leave a deadline
/// impossible to remove once set.
#[derive(Debug, Default)]
pub struct MetadataPatch {
    pub title: Option<String>,
    pub description: Option<Option<String>>,
    pub opens_at: Option<Option<DateTime<Utc>>>,
    pub closes_at: Option<Option<DateTime<Utc>>>,
    pub is_public: Option<bool>,
    pub participant_assistant: Option<bool>,
    pub participant_theme: Option<ParticipantTheme>,
}

/// The palettes a form's participant pages may use. One per
/// `[data-participant-theme]` block in ob-frontend/app/app.css, and one per
/// value the column's CHECK allows -- adding a theme touches all three.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ParticipantTheme {
    Rose,
    Emerald,
    Sky,
    Amber,
    Slate,
    Indigo,
}

impl ParticipantTheme {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Rose => "rose",
            Self::Emerald => "emerald",
            Self::Sky => "sky",
            Self::Amber => "amber",
            Self::Slate => "slate",
            Self::Indigo => "indigo",
        }
    }
}

pub async fn update_metadata(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    patch: MetadataPatch,
) -> sqlx::Result<Option<Form>> {
    sqlx::query_as!(
        Form,
        r#"UPDATE forms SET
             title       = coalesce($3, title),
             description = CASE WHEN $4 THEN $5 ELSE description END,
             opens_at    = CASE WHEN $6 THEN $7 ELSE opens_at END,
             closes_at   = CASE WHEN $8 THEN $9 ELSE closes_at END,
             is_public   = coalesce($10, is_public),
             participant_assistant = coalesce($11, participant_assistant),
             participant_theme = coalesce($12, participant_theme)
           WHERE clerk_org_id = $1 AND id = $2
           RETURNING id, title, description, status, opens_at, closes_at,
                     published_version_id, project_id, archived_at, created_by_clerk_user_id,
                  is_public, participant_assistant, participant_theme,
                     created_at, updated_at"#,
        org.as_str(),
        form_id,
        patch.title,
        patch.description.is_some(),
        patch.description.flatten(),
        patch.opens_at.is_some(),
        patch.opens_at.flatten(),
        patch.closes_at.is_some(),
        patch.closes_at.flatten(),
        patch.is_public,
        patch.participant_assistant,
        patch.participant_theme.map(ParticipantTheme::as_str),
    )
    .fetch_optional(db)
    .await
}

/// Archiving is orthogonal to status: a closed form that gets archived must
/// still remember it was closed.
pub async fn set_archived(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    user: &ClerkUserId,
    archived: bool,
) -> sqlx::Result<Option<Form>> {
    sqlx::query_as!(
        Form,
        r#"UPDATE forms SET
             archived_at = CASE WHEN $3 THEN now() ELSE NULL END,
             archived_by_clerk_user_id = CASE WHEN $3 THEN $4::text ELSE NULL END
           WHERE clerk_org_id = $1 AND id = $2
           RETURNING id, title, description, status, opens_at, closes_at,
                     published_version_id, project_id, archived_at, created_by_clerk_user_id,
                  is_public, participant_assistant, participant_theme,
                     created_at, updated_at"#,
        org.as_str(),
        form_id,
        archived,
        user.as_str()
    )
    .fetch_optional(db)
    .await
}

pub enum DeleteOutcome {
    Deleted,
    /// Somebody has started this form. Not a confirmation prompt: their answers
    /// are the thing the form exists to collect, and archiving keeps them.
    HasSubmissions {
        submissions: i64,
    },
    /// It feeds a board. Confirmable, exactly as detaching it is -- the cards
    /// can be rebuilt from the invitations, the notes on them cannot.
    HasCards {
        cards: i64,
        notes: i64,
    },
}

/// Deletes a form outright, but only while nobody has started it.
///
/// Everything below a form cascades -- versions, invitations, deliveries,
/// sessions, submissions, answers, attachments, cards -- so the row is all this
/// has to remove. Refusing while submissions exist is what makes that safe: no
/// submission means no answer and no attachment, so nothing is destroyed that
/// the object store still holds bytes for. (There is no orphan sweep yet, which
/// is the other half of that argument.)
///
/// Archive remains the answer for a form that *has* been used. This is for the
/// mistake you made two minutes ago.
pub async fn delete(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    discard_cards: bool,
) -> sqlx::Result<Option<DeleteOutcome>> {
    let mut tx = db.begin().await?;

    // Locked for the same reason detach locks: the counts below decide whether
    // the delete happens, and an invitation exchanged in between would make
    // them a lie.
    let found = sqlx::query_scalar!(
        "SELECT id FROM forms WHERE clerk_org_id = $1 AND id = $2 FOR UPDATE",
        org.as_str(),
        form_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if found.is_none() {
        return Ok(None);
    }

    let submissions = sqlx::query_scalar!(
        r#"SELECT count(*) AS "count!" FROM submissions WHERE form_id = $1"#,
        form_id,
    )
    .fetch_one(&mut *tx)
    .await?;

    if submissions > 0 {
        return Ok(Some(DeleteOutcome::HasSubmissions { submissions }));
    }

    let counts = sqlx::query!(
        r#"SELECT count(*) AS "cards!",
                  coalesce((SELECT count(*) FROM card_notes n
                            JOIN project_cards c2 ON c2.id = n.card_id
                            WHERE c2.form_id = $1), 0) AS "notes!"
           FROM project_cards c
           WHERE c.form_id = $1"#,
        form_id,
    )
    .fetch_one(&mut *tx)
    .await?;

    if counts.cards > 0 && !discard_cards {
        return Ok(Some(DeleteOutcome::HasCards {
            cards: counts.cards,
            notes: counts.notes,
        }));
    }

    sqlx::query!(
        "DELETE FROM forms WHERE clerk_org_id = $1 AND id = $2",
        org.as_str(),
        form_id,
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Some(DeleteOutcome::Deleted))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Deadline {
    pub id: Uuid,
    pub title: String,
    pub closes_at: DateTime<Utc>,
}

/// Published, unarchived forms that stop accepting submissions soon.
///
/// `closes_at IS NULL` means the form never auto-closes, so those are excluded
/// rather than sorted last.
pub async fn upcoming_deadlines(
    db: &PgPool,
    org: &OrgId,
    limit: i64,
) -> sqlx::Result<Vec<Deadline>> {
    sqlx::query_as!(
        Deadline,
        r#"SELECT id, title, closes_at AS "closes_at!"
           FROM forms
           WHERE clerk_org_id = $1
             AND archived_at IS NULL
             AND status = 'published'
             AND closes_at IS NOT NULL
             AND closes_at > now()
           ORDER BY closes_at
           LIMIT $2"#,
        org.as_str(),
        limit
    )
    .fetch_all(db)
    .await
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FormCounts {
    pub total: i64,
    pub published: i64,
    pub drafts: i64,
    pub closing_soon: i64,
}

pub async fn counts(db: &PgPool, org: &OrgId) -> sqlx::Result<FormCounts> {
    let row = sqlx::query!(
        r#"SELECT
             count(*)                                                    AS "total!",
             count(*) FILTER (WHERE status = 'published')                AS "published!",
             count(*) FILTER (WHERE status = 'draft')                    AS "drafts!",
             count(*) FILTER (WHERE status = 'published'
                                AND closes_at IS NOT NULL
                                AND closes_at BETWEEN now() AND now() + interval '7 days')
                                                                         AS "closing_soon!"
           FROM forms
           WHERE clerk_org_id = $1 AND archived_at IS NULL"#,
        org.as_str()
    )
    .fetch_one(db)
    .await?;

    Ok(FormCounts {
        total: row.total,
        published: row.published,
        drafts: row.drafts,
        closing_soon: row.closing_soon,
    })
}
