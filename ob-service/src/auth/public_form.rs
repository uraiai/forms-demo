// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! A form the team has opened to self-registration.
//!
//! The one way a caller with no credential at all comes to hold an [`OrgId`].
//! Every other one is minted from a verified token; this one is minted from a
//! `forms` row that a member marked public, and it is *that row's own* org --
//! nothing in the request names it. Being public is the team's statement that
//! anyone may ask this form for an invitation, so the row is the credential.
//!
//! What the `OrgId` then reaches is exactly what the join routes call with it:
//! a lookup of this form's invitations by address, and the same create and
//! resend a member's invitation goes through. It never reaches a session.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::OrgId;
use crate::repo::participants;

pub struct PublicForm {
    pub org: OrgId,
    pub form_id: Uuid,
    pub title: String,
    pub description: Option<String>,
    pub closes_at: Option<DateTime<Utc>>,
    pub accepting: bool,
    pub participant_theme: String,
}

/// Resolves a form by id, but only while it is public, published and not
/// archived. Every other form is absent, so a join link for a form that has
/// since been made private reads the same as one that never existed.
pub async fn resolve(db: &PgPool, form_id: Uuid) -> sqlx::Result<Option<PublicForm>> {
    let row = sqlx::query!(
        r#"SELECT id, clerk_org_id, title, description, status, opens_at, closes_at,
                  participant_theme
           FROM forms
           WHERE id = $1
             AND is_public
             AND archived_at IS NULL
             AND published_version_id IS NOT NULL"#,
        form_id
    )
    .fetch_optional(db)
    .await?;

    Ok(row.map(|r| PublicForm {
        accepting: participants::accepting(&r.status, r.opens_at, r.closes_at),
        org: OrgId::from_verified_claim(r.clerk_org_id),
        form_id: r.id,
        title: r.title,
        description: r.description,
        closes_at: r.closes_at,
        participant_theme: r.participant_theme,
    }))
}
