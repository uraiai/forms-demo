// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Boards, their columns, and the forms that feed them.
//!
//! Every function takes an `&OrgId` that only the auth extractors can mint, so
//! a lookup cannot escape its tenant, and a project in another org is *absent*
//! rather than forbidden.

use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::ids::{ClerkUserId, OrgId};
use crate::domain::pipeline::{
    self, LifecycleStatus, POSITION_STRIDE, StageKind, TemplateDefinition,
};
use crate::repo::cards;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Template {
    pub id: Uuid,
    pub slug: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub definition: serde_json::Value,
    /// Shipped with the product rather than authored by this org.
    pub built_in: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub created_from_template_id: Option<Uuid>,
    pub archived_at: Option<DateTime<Utc>>,
    pub created_by_clerk_user_id: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProjectSummary {
    #[serde(flatten)]
    pub project: Project,
    pub forms: i64,
    pub cards: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Stage {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub position: i32,
    pub kind: String,
    pub archived_at: Option<DateTime<Utc>>,
}

/// Which column absorbs a lifecycle status. A status missing from this list is
/// hidden; two entries sharing a `stage_id` are combined into one column.
#[derive(Debug, Clone, serde::Serialize)]
pub struct StageStatus {
    pub status: String,
    pub stage_id: Uuid,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Label {
    pub id: Uuid,
    pub name: String,
    pub color: String,
    pub position: i32,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AttachedForm {
    pub id: Uuid,
    pub title: String,
    pub status: String,
    pub cards: i64,
}

/// Board movement, per column. Deliberately *not* the response-lifecycle
/// funnel: see [`crate::repo::submissions::funnel`] for that one, and the
/// module docs on why neither is derived from the other.
#[derive(Debug, Clone, serde::Serialize)]
pub struct StageMetric {
    pub stage_id: Uuid,
    pub name: String,
    pub position: i32,
    /// Cards sitting here now, excluding withdrawn invitations.
    pub current: i64,
    /// Distinct cards that have ever entered, however many times they bounced.
    pub ever_entered: i64,
    /// Visits that have since ended — the population the median is over.
    pub closed_visits: i64,
    pub median_dwell_seconds: Option<f64>,
}

/// Outcome of detaching a form, so the handler can tell the user exactly what a
/// confirmation would destroy. Notes are the only thing on a card that cannot
/// be rebuilt from the form data.
pub enum DetachOutcome {
    Detached,
    HasCards { cards: i64, notes: i64 },
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/// Built-in templates plus this org's own.
pub async fn list_templates(db: &PgPool, org: &OrgId) -> sqlx::Result<Vec<Template>> {
    sqlx::query_as!(
        Template,
        r#"SELECT id, slug, name, description, definition,
                  (clerk_org_id IS NULL) AS "built_in!"
           FROM project_templates
           WHERE clerk_org_id IS NULL OR clerk_org_id = $1
           ORDER BY (clerk_org_id IS NOT NULL), name"#,
        org.as_str(),
    )
    .fetch_all(db)
    .await
}

/// Snapshots a project's current shape as a reusable template.
pub async fn save_as_template(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    name: &str,
    description: Option<&str>,
) -> sqlx::Result<Option<Template>> {
    let Some(_) = get(db, org, project_id).await? else {
        return Ok(None);
    };

    let stages = stages(db, org, project_id).await?;
    let statuses = stage_statuses(db, org, project_id).await?;
    let labels = labels(db, org, project_id).await?;

    let definition = TemplateDefinition {
        template_version: 1,
        stages: stages
            .iter()
            .filter(|stage| stage.archived_at.is_none())
            .map(|stage| pipeline::TemplateStage {
                key: stage.id.to_string(),
                name: stage.name.clone(),
                description: stage.description.clone(),
                kind: if stage.kind == "system" {
                    StageKind::System
                } else {
                    StageKind::Manual
                },
                statuses: statuses
                    .iter()
                    .filter(|mapped| mapped.stage_id == stage.id)
                    .filter_map(|mapped| LifecycleStatus::parse(&mapped.status))
                    .collect(),
            })
            .collect(),
        labels: labels
            .iter()
            .map(|label| pipeline::TemplateLabel {
                name: label.name.clone(),
                color: label.color.clone(),
            })
            .collect(),
    };

    let document = serde_json::to_value(&definition).expect("a template always serializes");

    sqlx::query_as!(
        Template,
        r#"INSERT INTO project_templates (clerk_org_id, name, description, definition)
           VALUES ($1, $2, $3, $4)
           RETURNING id, slug, name, description, definition,
                     (clerk_org_id IS NULL) AS "built_in!""#,
        org.as_str(),
        name,
        description,
        document,
    )
    .fetch_optional(db)
    .await
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

pub async fn list(
    db: &PgPool,
    org: &OrgId,
    include_archived: bool,
) -> sqlx::Result<Vec<ProjectSummary>> {
    let rows = sqlx::query!(
        r#"SELECT p.id, p.name, p.description, p.created_from_template_id,
                  p.archived_at, p.created_by_clerk_user_id, p.created_at, p.updated_at,
                  (SELECT count(*) FROM forms f WHERE f.project_id = p.id) AS "forms!",
                  (SELECT count(*) FROM project_cards c WHERE c.project_id = p.id) AS "cards!"
           FROM projects p
           WHERE p.clerk_org_id = $1 AND ($2 OR p.archived_at IS NULL)
           ORDER BY p.created_at DESC"#,
        org.as_str(),
        include_archived,
    )
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| ProjectSummary {
            project: Project {
                id: row.id,
                name: row.name,
                description: row.description,
                created_from_template_id: row.created_from_template_id,
                archived_at: row.archived_at,
                created_by_clerk_user_id: row.created_by_clerk_user_id,
                created_at: row.created_at,
                updated_at: row.updated_at,
            },
            forms: row.forms,
            cards: row.cards,
        })
        .collect())
}

/// A project outside the caller's org simply is not found — 404, never 403, so
/// the response leaks nothing about whether the id exists.
pub async fn get(db: &PgPool, org: &OrgId, id: Uuid) -> sqlx::Result<Option<Project>> {
    sqlx::query_as!(
        Project,
        r#"SELECT id, name, description, created_from_template_id, archived_at,
                  created_by_clerk_user_id, created_at, updated_at
           FROM projects WHERE clerk_org_id = $1 AND id = $2"#,
        org.as_str(),
        id,
    )
    .fetch_optional(db)
    .await
}

/// Creates a board, optionally by adopting a template.
///
/// A template is **copied**, never linked. Published form versions are
/// immutable for the same reason: a board must not reshape under cards already
/// moving through it, so editing a template later leaves existing projects
/// alone. `created_from_template_id` records where it came from and nothing
/// reads through it.
pub async fn create(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
    name: &str,
    description: Option<&str>,
    template_id: Option<Uuid>,
) -> sqlx::Result<Result<Project, String>> {
    let definition = match template_id {
        None => None,
        Some(id) => {
            let row = sqlx::query!(
                r#"SELECT definition FROM project_templates
                   WHERE id = $1 AND (clerk_org_id IS NULL OR clerk_org_id = $2)"#,
                id,
                org.as_str(),
            )
            .fetch_optional(db)
            .await?;

            let Some(row) = row else {
                return Ok(Err("no such template".into()));
            };

            match serde_json::from_value::<TemplateDefinition>(row.definition) {
                Ok(definition) => Some(definition),
                Err(err) => return Ok(Err(format!("template is not readable: {err}"))),
            }
        }
    };

    // Validated before anything is written: adopting touches three tables, and
    // the status mapping is the last of them, so a document that claims one
    // status twice would otherwise fail after the stages were already created.
    if let Some(definition) = &definition
        && let Err(problem) = pipeline::validate_template(definition)
    {
        return Ok(Err(problem));
    }

    let mut tx = db.begin().await?;

    let project = sqlx::query_as!(
        Project,
        r#"INSERT INTO projects (clerk_org_id, created_by_clerk_user_id, name,
                                 description, created_from_template_id)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, name, description, created_from_template_id, archived_at,
                     created_by_clerk_user_id, created_at, updated_at"#,
        org.as_str(),
        user.as_str(),
        name,
        description,
        template_id,
    )
    .fetch_one(&mut *tx)
    .await?;

    if let Some(definition) = definition {
        adopt(&mut tx, org, project.id, &definition).await?;
    }

    tx.commit().await?;
    Ok(Ok(project))
}

/// Copies a template document into real stage, mapping and label rows.
async fn adopt(
    tx: &mut Transaction<'_, Postgres>,
    org: &OrgId,
    project_id: Uuid,
    definition: &TemplateDefinition,
) -> sqlx::Result<()> {
    for (position, stage) in definition.stages.iter().enumerate() {
        let stage_id = sqlx::query_scalar!(
            r#"INSERT INTO project_stages
                 (project_id, clerk_org_id, name, description, position, kind)
               VALUES ($1, $2, $3, $4, $5, $6)
               RETURNING id"#,
            project_id,
            org.as_str(),
            stage.name,
            stage.description,
            position as i32,
            stage.kind.as_str(),
        )
        .fetch_one(&mut **tx)
        .await?;

        for status in &stage.statuses {
            sqlx::query!(
                r#"INSERT INTO project_stage_statuses
                     (project_id, clerk_org_id, status, stage_id)
                   VALUES ($1, $2, $3, $4)"#,
                project_id,
                org.as_str(),
                status.as_str(),
                stage_id,
            )
            .execute(&mut **tx)
            .await?;
        }
    }

    for (position, label) in definition.labels.iter().enumerate() {
        sqlx::query!(
            r#"INSERT INTO project_labels
                 (project_id, clerk_org_id, name, color, position)
               VALUES ($1, $2, $3, $4, $5)"#,
            project_id,
            org.as_str(),
            label.name,
            label.color,
            position as i32,
        )
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

pub async fn update_metadata(
    db: &PgPool,
    org: &OrgId,
    id: Uuid,
    name: Option<&str>,
    description: Option<Option<&str>>,
) -> sqlx::Result<Option<Project>> {
    sqlx::query_as!(
        Project,
        r#"UPDATE projects
           SET name        = coalesce($3, name),
               description = CASE WHEN $4 THEN $5 ELSE description END
           WHERE clerk_org_id = $1 AND id = $2
           RETURNING id, name, description, created_from_template_id, archived_at,
                     created_by_clerk_user_id, created_at, updated_at"#,
        org.as_str(),
        id,
        name,
        description.is_some(),
        description.flatten(),
    )
    .fetch_optional(db)
    .await
}

pub async fn set_archived(
    db: &PgPool,
    org: &OrgId,
    id: Uuid,
    archived: bool,
) -> sqlx::Result<Option<Project>> {
    sqlx::query_as!(
        Project,
        r#"UPDATE projects
           SET archived_at = CASE WHEN $3 THEN coalesce(archived_at, now()) ELSE NULL END
           WHERE clerk_org_id = $1 AND id = $2
           RETURNING id, name, description, created_from_template_id, archived_at,
                     created_by_clerk_user_id, created_at, updated_at"#,
        org.as_str(),
        id,
        archived,
    )
    .fetch_optional(db)
    .await
}

// ---------------------------------------------------------------------------
// Stages, status mapping and labels
// ---------------------------------------------------------------------------

pub async fn stages(db: &PgPool, org: &OrgId, project_id: Uuid) -> sqlx::Result<Vec<Stage>> {
    sqlx::query_as!(
        Stage,
        r#"SELECT id, name, description, position, kind, archived_at
           FROM project_stages
           WHERE clerk_org_id = $1 AND project_id = $2
           ORDER BY position, id"#,
        org.as_str(),
        project_id,
    )
    .fetch_all(db)
    .await
}

pub async fn stage_statuses(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
) -> sqlx::Result<Vec<StageStatus>> {
    sqlx::query_as!(
        StageStatus,
        r#"SELECT status, stage_id FROM project_stage_statuses
           WHERE clerk_org_id = $1 AND project_id = $2
           ORDER BY status"#,
        org.as_str(),
        project_id,
    )
    .fetch_all(db)
    .await
}

pub async fn create_stage(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    name: &str,
    description: Option<&str>,
) -> sqlx::Result<Option<Stage>> {
    // Appended after the last column. New stages are always manual: a system
    // stage is defined by the statuses it absorbs, which is set through the
    // mapping endpoint.
    sqlx::query_as!(
        Stage,
        r#"INSERT INTO project_stages (project_id, clerk_org_id, name, description,
                                       position, kind)
           SELECT p.id, p.clerk_org_id, $3, $4,
                  coalesce((SELECT max(s.position) + 1 FROM project_stages s
                            WHERE s.project_id = p.id), 0),
                  'manual'
           FROM projects p
           WHERE p.clerk_org_id = $1 AND p.id = $2
           RETURNING id, name, description, position, kind, archived_at"#,
        org.as_str(),
        project_id,
        name,
        description,
    )
    .fetch_optional(db)
    .await
}

pub async fn update_stage(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    stage_id: Uuid,
    name: Option<&str>,
    description: Option<Option<&str>>,
    position: Option<i32>,
) -> sqlx::Result<Option<Stage>> {
    sqlx::query_as!(
        Stage,
        r#"UPDATE project_stages
           SET name        = coalesce($4, name),
               description = CASE WHEN $5 THEN $6 ELSE description END,
               position    = coalesce($7, position)
           WHERE clerk_org_id = $1 AND project_id = $2 AND id = $3
           RETURNING id, name, description, position, kind, archived_at"#,
        org.as_str(),
        project_id,
        stage_id,
        name,
        description.is_some(),
        description.flatten(),
        position,
    )
    .fetch_optional(db)
    .await
}

pub enum ReorderOutcome {
    Reordered(Vec<Stage>),
    /// The list did not name exactly this board's live columns — somebody added
    /// or archived one while the drag was in flight.
    Stale,
}

/// Rewrites the column order from a complete list of ids.
///
/// Whole-list rather than one stage's `position`, for the reason the migration
/// gives for leaving `(project_id, position)` un-uniqued: reordering rewrites
/// the list, and no single integer from a browser describes an arrangement
/// unambiguously. It is also why this cannot take the neighbour ids a card drop
/// takes — there are few enough columns that the client knows the whole intended
/// order and can simply say it.
///
/// Requiring the list to name *exactly* the live columns is what makes it
/// idempotent and safe: a client working from a stale board is refused rather
/// than silently reordering a set it no longer describes.
///
/// Archived stages keep whatever position they had. They are filtered out of
/// every board and settings view, and there is no unique constraint for their
/// stale numbers to collide with.
pub async fn set_stage_order(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    order: &[Uuid],
) -> sqlx::Result<Option<ReorderOutcome>> {
    let mut tx = db.begin().await?;

    let project = sqlx::query_scalar!(
        "SELECT id FROM projects WHERE clerk_org_id = $1 AND id = $2 FOR UPDATE",
        org.as_str(),
        project_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if project.is_none() {
        return Ok(None);
    }

    // Taken under the project lock, so it cannot change between the check and
    // the rewrite.
    let live: Vec<Uuid> = sqlx::query_scalar!(
        "SELECT id FROM project_stages
         WHERE clerk_org_id = $1 AND project_id = $2 AND archived_at IS NULL",
        org.as_str(),
        project_id,
    )
    .fetch_all(&mut *tx)
    .await?;

    if live.len() != order.len() || !live.iter().all(|id| order.contains(id)) {
        return Ok(Some(ReorderOutcome::Stale));
    }

    sqlx::query!(
        r#"UPDATE project_stages s
              SET position = (o.ord - 1)::int
             FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id, ord)
            WHERE s.clerk_org_id = $1 AND s.project_id = $2 AND s.id = o.id"#,
        org.as_str(),
        project_id,
        order,
    )
    .execute(&mut *tx)
    .await?;

    let stages = sqlx::query_as!(
        Stage,
        r#"SELECT id, name, description, position, kind, archived_at
           FROM project_stages
           WHERE clerk_org_id = $1 AND project_id = $2
           ORDER BY position, id"#,
        org.as_str(),
        project_id,
    )
    .fetch_all(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Some(ReorderOutcome::Reordered(stages)))
}

/// Retires a column, moving whatever is in it somewhere else first.
///
/// Archive rather than delete: `card_transitions` points at stages, so a hard
/// delete would either be blocked by the card FK or shred the funnel. A
/// destination is required rather than optional — dropping the cards on the
/// floor is never what somebody tidying their board meant.
pub async fn archive_stage(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    stage_id: Uuid,
    move_cards_to: Uuid,
    user: &ClerkUserId,
) -> sqlx::Result<Option<()>> {
    if stage_id == move_cards_to {
        return Ok(None);
    }

    let mut tx = db.begin().await?;

    let target = sqlx::query_scalar!(
        r#"SELECT id FROM project_stages
           WHERE clerk_org_id = $1 AND project_id = $2 AND id = $3
             AND archived_at IS NULL
           FOR UPDATE"#,
        org.as_str(),
        project_id,
        move_cards_to,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if target.is_none() {
        return Ok(None);
    }

    let archived = sqlx::query_scalar!(
        r#"UPDATE project_stages SET archived_at = now()
           WHERE clerk_org_id = $1 AND project_id = $2 AND id = $3
             AND archived_at IS NULL
           RETURNING id"#,
        org.as_str(),
        project_id,
        stage_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if archived.is_none() {
        return Ok(None);
    }

    // Every card that has to move gets its own transition row, so the funnel
    // does not show a cohort teleporting.
    sqlx::query!(
        // The positions are computed in their own CTE because Postgres does not
        // allow a window function in an UPDATE's SET list.
        r#"WITH placed AS (
               SELECT c.id, c.invitation_id,
                      least(2100000000::bigint,
                            coalesce((SELECT max(p.position)
                                      FROM project_cards p
                                      WHERE p.stage_id = $4), 0)
                              + $6 * row_number() OVER (ORDER BY c.position, c.id))::int
                        AS new_position
               FROM project_cards c
               WHERE c.clerk_org_id = $1 AND c.project_id = $2 AND c.stage_id = $3
           ),
           moved AS (
               UPDATE project_cards c
                  SET stage_id = $4,
                      entered_stage_at = now(),
                      position = p.new_position
                 FROM placed p
                WHERE c.id = p.id
               RETURNING c.id, c.invitation_id
           )
           INSERT INTO card_transitions
               (card_id, project_id, clerk_org_id, invitation_id,
                from_stage_id, to_stage_id, moved_by_clerk_user_id)
           SELECT id, $2, $1, invitation_id, $3, $4, $5 FROM moved"#,
        org.as_str(),
        project_id,
        stage_id,
        move_cards_to,
        user.as_str(),
        i64::from(POSITION_STRIDE),
    )
    .execute(&mut *tx)
    .await?;

    // An archived system stage must give up the statuses it absorbed, or they
    // point at a column nobody can see.
    sqlx::query!(
        "DELETE FROM project_stage_statuses WHERE project_id = $1 AND stage_id = $2",
        project_id,
        stage_id,
    )
    .execute(&mut *tx)
    .await?;

    cards::resync_project(&mut tx, org, project_id).await?;

    tx.commit().await?;
    Ok(Some(()))
}

/// Replaces the whole status→column mapping, then re-places every auto-tracked
/// card against it.
///
/// Whole-document rather than per-status, because the three things an owner
/// does here — hide, rename, combine — are edits to the arrangement as a whole,
/// and a partial apply would leave a status pointing at a column that the same
/// edit was about to remove.
pub async fn set_stage_statuses(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    mapping: &[(LifecycleStatus, Uuid)],
) -> sqlx::Result<Option<Vec<StageStatus>>> {
    let mut tx = db.begin().await?;

    let project = sqlx::query_scalar!(
        "SELECT id FROM projects WHERE clerk_org_id = $1 AND id = $2 FOR UPDATE",
        org.as_str(),
        project_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if project.is_none() {
        return Ok(None);
    }

    sqlx::query!(
        "DELETE FROM project_stage_statuses WHERE project_id = $1",
        project_id,
    )
    .execute(&mut *tx)
    .await?;

    for (status, stage_id) in mapping {
        // The composite FK rejects a stage from another board, so a caller
        // cannot map a status onto somebody else's column.
        let inserted = sqlx::query!(
            r#"INSERT INTO project_stage_statuses
                 (project_id, clerk_org_id, status, stage_id)
               SELECT $1, $2, $3, s.id
               FROM project_stages s
               WHERE s.id = $4 AND s.project_id = $1 AND s.archived_at IS NULL"#,
            project_id,
            org.as_str(),
            status.as_str(),
            stage_id,
        )
        .execute(&mut *tx)
        .await?;

        if inserted.rows_affected() == 0 {
            return Ok(None);
        }
    }

    // A stage that now absorbs a status is a system stage by definition, and
    // one that absorbs none is manual. Kept in step here rather than asked of
    // the caller, so `kind` can never disagree with the mapping.
    sqlx::query!(
        r#"UPDATE project_stages s
           SET kind = CASE WHEN EXISTS (
                   SELECT 1 FROM project_stage_statuses m WHERE m.stage_id = s.id
               ) THEN 'system' ELSE 'manual' END
           WHERE s.project_id = $1"#,
        project_id,
    )
    .execute(&mut *tx)
    .await?;

    cards::resync_project(&mut tx, org, project_id).await?;

    let updated = sqlx::query_as!(
        StageStatus,
        r#"SELECT status, stage_id FROM project_stage_statuses
           WHERE project_id = $1 ORDER BY status"#,
        project_id,
    )
    .fetch_all(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Some(updated))
}

pub async fn labels(db: &PgPool, org: &OrgId, project_id: Uuid) -> sqlx::Result<Vec<Label>> {
    sqlx::query_as!(
        Label,
        r#"SELECT id, name, color, position FROM project_labels
           WHERE clerk_org_id = $1 AND project_id = $2
           ORDER BY position, id"#,
        org.as_str(),
        project_id,
    )
    .fetch_all(db)
    .await
}

pub async fn create_label(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    name: &str,
    color: &str,
) -> sqlx::Result<Option<Label>> {
    sqlx::query_as!(
        Label,
        r#"INSERT INTO project_labels (project_id, clerk_org_id, name, color, position)
           SELECT p.id, p.clerk_org_id, $3, $4,
                  coalesce((SELECT max(l.position) + 1 FROM project_labels l
                            WHERE l.project_id = p.id), 0)
           FROM projects p
           WHERE p.clerk_org_id = $1 AND p.id = $2
           RETURNING id, name, color, position"#,
        org.as_str(),
        project_id,
        name,
        color,
    )
    .fetch_optional(db)
    .await
}

pub async fn update_label(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    label_id: Uuid,
    name: Option<&str>,
    color: Option<&str>,
) -> sqlx::Result<Option<Label>> {
    sqlx::query_as!(
        Label,
        r#"UPDATE project_labels
           SET name = coalesce($4, name), color = coalesce($5, color)
           WHERE clerk_org_id = $1 AND project_id = $2 AND id = $3
           RETURNING id, name, color, position"#,
        org.as_str(),
        project_id,
        label_id,
        name,
        color,
    )
    .fetch_optional(db)
    .await
}

pub async fn delete_label(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    label_id: Uuid,
) -> sqlx::Result<bool> {
    let done = sqlx::query!(
        "DELETE FROM project_labels WHERE clerk_org_id = $1 AND project_id = $2 AND id = $3",
        org.as_str(),
        project_id,
        label_id,
    )
    .execute(db)
    .await?;

    Ok(done.rows_affected() == 1)
}

// ---------------------------------------------------------------------------
// Forms on a board
// ---------------------------------------------------------------------------

pub async fn attached_forms(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
) -> sqlx::Result<Vec<AttachedForm>> {
    sqlx::query_as!(
        AttachedForm,
        r#"SELECT f.id, f.title, f.status,
                  (SELECT count(*) FROM project_cards c WHERE c.form_id = f.id)
                    AS "cards!"
           FROM forms f
           WHERE f.clerk_org_id = $1 AND f.project_id = $2
           ORDER BY f.created_at"#,
        org.as_str(),
        project_id,
    )
    .fetch_all(db)
    .await
}

/// Points a form at a board and backfills a card for everyone already invited.
///
/// The backfill writes each card's **real** history, not `now()`: the three
/// timestamps it needs already exist on `invitations` and `submissions`, and
/// stamping the attach time instead would start every dwell measurement at the
/// same instant and make the funnel meaningless on day one.
pub async fn attach_form(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    form_id: Uuid,
) -> sqlx::Result<Result<i64, String>> {
    let mut tx = db.begin().await?;

    let project = sqlx::query_scalar!(
        "SELECT id FROM projects WHERE clerk_org_id = $1 AND id = $2 FOR UPDATE",
        org.as_str(),
        project_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if project.is_none() {
        return Ok(Err("no such project".into()));
    }

    let form = sqlx::query!(
        "SELECT id, project_id FROM forms WHERE clerk_org_id = $1 AND id = $2 FOR UPDATE",
        org.as_str(),
        form_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(form) = form else {
        return Ok(Err("no such form".into()));
    };

    if let Some(existing) = form.project_id
        && existing != project_id
    {
        return Ok(Err("that form already feeds another board".into()));
    }

    sqlx::query!(
        "UPDATE forms SET project_id = $3 WHERE clerk_org_id = $1 AND id = $2",
        org.as_str(),
        form_id,
        project_id,
    )
    .execute(&mut *tx)
    .await?;

    // Revoked invitations get no card: two of them for one address would both
    // sit outside the `lifecycle_status <> 'submitted'` partial index and
    // collide, and a withdrawn invitation is exactly what the board is not
    // about. It also keeps the board agreeing with the analytics funnel, which
    // repeats the same filter on every stage.
    let created = sqlx::query!(
        r#"INSERT INTO project_cards
             (project_id, clerk_org_id, form_id, invitation_id, email,
              lifecycle_status, stage_id, position, entered_stage_at, created_at)
           SELECT $2, $1, $3, i.id, i.email, live.status, m.stage_id,
                  least(2100000000::bigint,
                        $4 * (row_number() OVER (PARTITION BY m.stage_id
                                                 ORDER BY live.ts, i.id) - 1))::int,
                  live.ts,
                  i.created_at
           FROM invitations i
           LEFT JOIN submissions s ON s.invitation_id = i.id
           CROSS JOIN LATERAL (
               SELECT CASE WHEN s.submitted_at IS NOT NULL THEN 'submitted'
                           WHEN s.id IS NOT NULL           THEN 'in_progress'
                           ELSE 'invited' END AS status,
                      coalesce(s.submitted_at, s.first_opened_at, i.created_at) AS ts
           ) live
           LEFT JOIN project_stage_statuses m
             ON m.project_id = $2 AND m.status = live.status
           WHERE i.clerk_org_id = $1 AND i.form_id = $3 AND i.status <> 'revoked'
           ON CONFLICT DO NOTHING"#,
        org.as_str(),
        project_id,
        form_id,
        i64::from(POSITION_STRIDE),
    )
    .execute(&mut *tx)
    .await?;

    // The history each of those cards would have accumulated had the board
    // existed all along. `lag` returning NULL covers both "no earlier event"
    // and "was off the board", which mean the same thing here, and the
    // `IS DISTINCT FROM` filter drops the steps where a combined column means
    // the card never actually moved.
    sqlx::query!(
        r#"WITH fresh AS (
               SELECT c.id, c.invitation_id
               FROM project_cards c
               WHERE c.clerk_org_id = $1 AND c.project_id = $2 AND c.form_id = $3
                 AND NOT EXISTS (
                     SELECT 1 FROM card_transitions t WHERE t.card_id = c.id
                 )
           ),
           events AS (
               SELECT f.id AS card_id, f.invitation_id,
                      'invited'::text AS status, i.created_at AS ts
               FROM fresh f JOIN invitations i ON i.id = f.invitation_id
               UNION ALL
               SELECT f.id, f.invitation_id, 'in_progress', s.first_opened_at
               FROM fresh f JOIN submissions s ON s.invitation_id = f.invitation_id
               WHERE s.first_opened_at IS NOT NULL
               UNION ALL
               SELECT f.id, f.invitation_id, 'submitted', s.submitted_at
               FROM fresh f JOIN submissions s ON s.invitation_id = f.invitation_id
               WHERE s.submitted_at IS NOT NULL
           ),
           walked AS (
               SELECT e.card_id, e.invitation_id, e.ts, m.stage_id,
                      lag(m.stage_id) OVER (PARTITION BY e.card_id ORDER BY e.ts)
                        AS prev_stage
               FROM events e
               LEFT JOIN project_stage_statuses m
                 ON m.project_id = $2 AND m.status = e.status
           )
           INSERT INTO card_transitions
               (card_id, project_id, clerk_org_id, invitation_id,
                from_stage_id, to_stage_id, occurred_at)
           SELECT card_id, $2, $1, invitation_id, prev_stage, stage_id, ts
           FROM walked
           WHERE stage_id IS DISTINCT FROM prev_stage"#,
        org.as_str(),
        project_id,
        form_id,
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Ok(created.rows_affected() as i64))
}

/// Takes a form off a board.
///
/// Refuses while cards exist unless `discard_cards` says otherwise, and reports
/// how much would be lost so the confirmation can be specific. The database
/// enforces this independently: `project_cards (form_id, project_id)` references
/// `forms (id, project_id)`, so nulling the column with cards still attached is
/// rejected outright rather than leaving them frozen on a board that no longer
/// feeds them.
pub async fn detach_form(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    form_id: Uuid,
    discard_cards: bool,
) -> sqlx::Result<Option<DetachOutcome>> {
    let mut tx = db.begin().await?;

    let attached = sqlx::query_scalar!(
        r#"SELECT id FROM forms
           WHERE clerk_org_id = $1 AND id = $2 AND project_id = $3
           FOR UPDATE"#,
        org.as_str(),
        form_id,
        project_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if attached.is_none() {
        return Ok(None);
    }

    let counts = sqlx::query!(
        r#"SELECT count(*) AS "cards!",
                  coalesce((SELECT count(*) FROM card_notes n
                            JOIN project_cards c2 ON c2.id = n.card_id
                            WHERE c2.form_id = $1 AND c2.project_id = $2), 0)
                    AS "notes!"
           FROM project_cards c
           WHERE c.form_id = $1 AND c.project_id = $2"#,
        form_id,
        project_id,
    )
    .fetch_one(&mut *tx)
    .await?;

    if counts.cards > 0 && !discard_cards {
        return Ok(Some(DetachOutcome::HasCards {
            cards: counts.cards,
            notes: counts.notes,
        }));
    }

    sqlx::query!(
        "DELETE FROM project_cards WHERE form_id = $1 AND project_id = $2",
        form_id,
        project_id,
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query!(
        "UPDATE forms SET project_id = NULL WHERE clerk_org_id = $1 AND id = $2",
        org.as_str(),
        form_id,
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Some(DetachOutcome::Detached))
}

// ---------------------------------------------------------------------------
// Board metrics
// ---------------------------------------------------------------------------

/// Per-column board movement.
///
/// Dwell is measured over **closed** visits only. Counting the cards still
/// sitting in a stage would censor every long stay at "now minus entered",
/// dragging the median toward zero exactly when a column is backing up — the
/// one situation the number exists to reveal. `closed_visits` comes back
/// alongside so the view can say what the median is actually over.
pub async fn stage_metrics(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
) -> sqlx::Result<Vec<StageMetric>> {
    sqlx::query_as!(
        StageMetric,
        r#"WITH spans AS (
               -- Each arrival paired with the departure that closed it. The
               -- last arrival for a card has no lead(), which is precisely the
               -- column that card is sitting in now.
               SELECT t.card_id,
                      t.to_stage_id AS stage_id,
                      t.occurred_at AS entered_at,
                      lead(t.occurred_at) OVER (
                          PARTITION BY t.card_id ORDER BY t.occurred_at, t.id
                      ) AS left_at
               FROM card_transitions t
               WHERE t.clerk_org_id = $1 AND t.project_id = $2
                 AND t.to_stage_id IS NOT NULL
           )
           SELECT s.id       AS "stage_id!",
                  s.name     AS "name!",
                  s.position AS "position!",
                  coalesce(cur.n, 0)            AS "current!",
                  coalesce(sp.ever_entered, 0)  AS "ever_entered!",
                  coalesce(sp.closed_visits, 0) AS "closed_visits!",
                  sp.median_dwell_seconds       AS "median_dwell_seconds?"
           FROM project_stages s
           -- LATERAL rather than a grouped join so a column nobody has ever
           -- entered still returns a row of zeros; a funnel that omits its
           -- empty stages is a funnel with a hole in it.
           LEFT JOIN LATERAL (
               SELECT count(*) AS n
               FROM project_cards c
               WHERE c.stage_id = s.id AND c.lifecycle_status <> 'revoked'
           ) cur ON true
           LEFT JOIN LATERAL (
               SELECT count(DISTINCT sp.card_id) AS ever_entered,
                      count(*) FILTER (WHERE sp.left_at IS NOT NULL) AS closed_visits,
                      percentile_cont(0.5) WITHIN GROUP (
                          ORDER BY extract(epoch FROM (sp.left_at - sp.entered_at))
                      ) FILTER (WHERE sp.left_at IS NOT NULL) AS median_dwell_seconds
               FROM spans sp
               WHERE sp.stage_id = s.id
           ) sp ON true
           WHERE s.clerk_org_id = $1 AND s.project_id = $2
             AND s.archived_at IS NULL
           ORDER BY s.position, s.id"#,
        org.as_str(),
        project_id,
    )
    .fetch_all(db)
    .await
}
