// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! What the sidebar shows: a member's pinned forms and projects, and the ones
//! the org touched most recently.
//!
//! Every function takes an `&OrgId` for the same reason the rest of `repo`
//! does, and a `&ClerkUserId` besides -- a pin belongs to one member of one
//! org, and both halves of that are needed to find it again.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::{ClerkUserId, OrgId};

/// A form as the sidebar draws it: enough to render a row and nothing more.
/// The forms page is one click away and already carries the rest.
#[derive(Debug, Clone, serde::Serialize)]
pub struct NavForm {
    pub id: Uuid,
    pub title: String,
    /// Drawn as a dot beside the row, so a draft is distinguishable from what
    /// participants can actually see.
    pub status: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NavProject {
    pub id: Uuid,
    pub name: String,
    pub updated_at: DateTime<Utc>,
}

/// Which of the two lists a pin belongs to. The route's path segment parses
/// into this, so `/api/nav/pins/forms` and the column it writes are decided in
/// one place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PinKind {
    Forms,
    Projects,
}

/// Pinned forms, in the order the member dragged them into.
///
/// Archived forms are dropped rather than unpinned: archiving is reversible, so
/// the pin outlives it and the row reappears on restore. A form that is
/// *deleted* takes its pin with it -- see the cascade in the migration.
pub async fn pinned_forms(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
) -> sqlx::Result<Vec<NavForm>> {
    sqlx::query_as!(
        NavForm,
        r#"SELECT f.id, f.title, f.status, f.updated_at
           FROM user_pins p
           JOIN forms f ON f.id = p.form_id AND f.clerk_org_id = $1
           WHERE p.clerk_org_id = $1 AND p.clerk_user_id = $2 AND p.form_id IS NOT NULL
             AND f.archived_at IS NULL
           ORDER BY p.position"#,
        org.as_str(),
        user.as_str(),
    )
    .fetch_all(db)
    .await
}

/// The rest of the section: whatever the org edited last, minus anything
/// already shown above it.
///
/// Org-wide rather than per-member on purpose. "What has been happening here"
/// is the more useful question on a team where one person writes a form and
/// another one publishes it, and it needs no history table to answer.
pub async fn recent_forms(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
    limit: i64,
) -> sqlx::Result<Vec<NavForm>> {
    sqlx::query_as!(
        NavForm,
        r#"SELECT f.id, f.title, f.status, f.updated_at
           FROM forms f
           WHERE f.clerk_org_id = $1
             AND f.archived_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM user_pins p
               WHERE p.clerk_org_id = $1 AND p.clerk_user_id = $2 AND p.form_id = f.id
             )
           ORDER BY f.updated_at DESC
           LIMIT $3"#,
        org.as_str(),
        user.as_str(),
        limit,
    )
    .fetch_all(db)
    .await
}

pub async fn pinned_projects(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
) -> sqlx::Result<Vec<NavProject>> {
    sqlx::query_as!(
        NavProject,
        r#"SELECT pr.id, pr.name, pr.updated_at
           FROM user_pins p
           JOIN projects pr ON pr.id = p.project_id AND pr.clerk_org_id = $1
           WHERE p.clerk_org_id = $1 AND p.clerk_user_id = $2 AND p.project_id IS NOT NULL
             AND pr.archived_at IS NULL
           ORDER BY p.position"#,
        org.as_str(),
        user.as_str(),
    )
    .fetch_all(db)
    .await
}

pub async fn recent_projects(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
    limit: i64,
) -> sqlx::Result<Vec<NavProject>> {
    sqlx::query_as!(
        NavProject,
        r#"SELECT pr.id, pr.name, pr.updated_at
           FROM projects pr
           WHERE pr.clerk_org_id = $1
             AND pr.archived_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM user_pins p
               WHERE p.clerk_org_id = $1 AND p.clerk_user_id = $2 AND p.project_id = pr.id
             )
           ORDER BY pr.updated_at DESC
           LIMIT $3"#,
        org.as_str(),
        user.as_str(),
        limit,
    )
    .fetch_all(db)
    .await
}

/// Rewrite one member's pinned list for one kind, whole.
///
/// Pinning, unpinning and reordering are all this one call: the client holds
/// the list, and sends back what it should now be. Last write wins between two
/// tabs, which is the right trade for a preference only its owner can change --
/// the alternative is a version on a sidebar.
///
/// The insert JOINs rather than trusting the ids: an id from another org, or
/// one that no longer exists, is silently dropped instead of becoming a pin
/// that can never resolve. A stale tab reordering a since-deleted form
/// therefore loses that row and keeps the rest.
pub async fn set_pins(
    db: &PgPool,
    org: &OrgId,
    user: &ClerkUserId,
    kind: PinKind,
    ids: &[Uuid],
) -> sqlx::Result<()> {
    let mut tx = db.begin().await?;

    match kind {
        PinKind::Forms => {
            sqlx::query!(
                "DELETE FROM user_pins
                 WHERE clerk_org_id = $1 AND clerk_user_id = $2 AND form_id IS NOT NULL",
                org.as_str(),
                user.as_str(),
            )
            .execute(&mut *tx)
            .await?;

            sqlx::query!(
                "INSERT INTO user_pins (clerk_org_id, clerk_user_id, form_id, position)
                 SELECT $1, $2, f.id, i.ord::int
                 FROM unnest($3::uuid[]) WITH ORDINALITY AS i(id, ord)
                 JOIN forms f ON f.id = i.id AND f.clerk_org_id = $1",
                org.as_str(),
                user.as_str(),
                ids,
            )
            .execute(&mut *tx)
            .await?;
        }
        PinKind::Projects => {
            sqlx::query!(
                "DELETE FROM user_pins
                 WHERE clerk_org_id = $1 AND clerk_user_id = $2 AND project_id IS NOT NULL",
                org.as_str(),
                user.as_str(),
            )
            .execute(&mut *tx)
            .await?;

            sqlx::query!(
                "INSERT INTO user_pins (clerk_org_id, clerk_user_id, project_id, position)
                 SELECT $1, $2, pr.id, i.ord::int
                 FROM unnest($3::uuid[]) WITH ORDINALITY AS i(id, ord)
                 JOIN projects pr ON pr.id = i.id AND pr.clerk_org_id = $1",
                org.as_str(),
                user.as_str(),
                ids,
            )
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await
}
