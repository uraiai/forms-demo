// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use uuid::Uuid;

use crate::auth::capabilities::{Allow, caps};
use crate::domain::validate::SchemaIssue;
use crate::error::AppError;
use crate::mailer::{Outgoing, invitation_email};
use crate::repo::forms;
use crate::repo::invitations::{self, CreateOutcome, ResendOutcome, Source};
use crate::state::AppState;

pub async fn list(
    State(state): State<AppState>,
    ctx: Allow<caps::InvitationManage>,
    Path(form_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    // Scoped lookup first: a form in another org is absent, so this 404s rather
    // than leaking that the id exists.
    forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let invitations = invitations::list(&state.db, &ctx.org, form_id).await?;
    Ok(Json(json!({ "invitations": invitations })))
}

#[derive(serde::Deserialize)]
pub struct CreateInvitations {
    /// Accepts a batch, because inviting a cohort one at a time is the common
    /// case and a round-trip per address is needless.
    pub emails: Vec<String>,
}

pub async fn create(
    State(state): State<AppState>,
    ctx: Allow<caps::InvitationManage>,
    Path(form_id): Path<Uuid>,
    Json(body): Json<CreateInvitations>,
) -> Result<Response, AppError> {
    let form = forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    if form.published_version_id.is_none() {
        return Err(AppError::Invalid(vec![SchemaIssue::new(
            "/",
            "publish the form before inviting anyone",
        )]));
    }

    let mut sent = Vec::new();
    let mut skipped = Vec::new();

    for raw in &body.emails {
        let email = invitations::normalize_email(raw);
        if email.is_empty() || !email.contains('@') {
            skipped.push(json!({ "email": raw, "reason": "not_an_email" }));
            continue;
        }

        match invitations::create(&state.db, &ctx.org, form_id, &email, Source::Team).await? {
            CreateOutcome::AlreadyInvited => {
                skipped.push(json!({ "email": email, "reason": "already_invited" }));
            }
            CreateOutcome::Suppressed => {
                skipped.push(json!({ "email": email, "reason": "suppressed" }));
            }
            CreateOutcome::Created { invitation, secret } => {
                let title = &form.title;
                deliver(&state, invitation.id, &email, &secret, "invite", |link| {
                    invitation_email(&email, title, link, None)
                })
                .await?;
                sent.push(invitation);
            }
        }
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({ "sent": sent, "skipped": skipped })),
    )
        .into_response())
}

pub async fn resend(
    State(state): State<AppState>,
    ctx: Allow<caps::InvitationManage>,
    Path((form_id, invitation_id)): Path<(Uuid, Uuid)>,
) -> Result<Response, AppError> {
    let form = forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    match invitations::rotate_for_resend(&state.db, &ctx.org, invitation_id).await? {
        ResendOutcome::NotFound => Err(AppError::NotFound),
        ResendOutcome::RateLimited => Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "resend_rate_limited" })),
        )
            .into_response()),
        ResendOutcome::Ready { email, secret, .. } => {
            deliver(&state, invitation_id, &email, &secret, "reminder", |link| {
                invitation_email(&email, &form.title, link, None)
            })
            .await?;
            Ok(Json(json!({ "resent": true })).into_response())
        }
    }
}

pub async fn revoke(
    State(state): State<AppState>,
    ctx: Allow<caps::InvitationManage>,
    Path((form_id, invitation_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, AppError> {
    forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    if !invitations::revoke(&state.db, &ctx.org, invitation_id).await? {
        return Err(AppError::NotFound);
    }
    Ok(Json(json!({ "revoked": true })))
}

/// Sends and records the attempt. A send failure is recorded and surfaced, not
/// swallowed: the owner needs to know an address never received anything.
///
/// `compose` words the message around the link, which only this function
/// builds: a member's invitation and a public form's join request say different
/// things, and neither caller should know what a link looks like.
pub(crate) async fn deliver(
    state: &AppState,
    invitation_id: Uuid,
    email: &str,
    secret: &str,
    kind: &str,
    compose: impl FnOnce(&str) -> Outgoing,
) -> Result<(), AppError> {
    let link = format!("{}/f/{}", state.config.public_base_url, secret);
    let mail = compose(&link);

    let result = state.mailer.send(mail).await.map_err(|e| format!("{e:#}"));

    let mut tx = state.db.begin().await?;
    invitations::record_delivery(&mut tx, invitation_id, kind, result.clone()).await?;
    tx.commit().await?;

    match result {
        Ok(_) => Ok(()),
        Err(e) => {
            tracing::error!(%email, error = %e, "invitation delivery failed");
            Err(AppError::Internal(anyhow::anyhow!(
                "could not send the invitation email"
            )))
        }
    }
}
