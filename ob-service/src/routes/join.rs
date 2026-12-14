// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! `/api/p/join/*` -- asking a public form for an invitation.
//!
//! No credential at all, which is why these two routes do so little: show what
//! the form is called, and email a link to an address. They create no session
//! and set no cookie. Whoever typed the address proves they own it by opening
//! the link, and from there they are an invitee like any other -- the same
//! landing page, the same exchange, the same `ParticipantCtx`.

use axum::Json;
use axum::extract::{Path, State};
use serde_json::json;
use uuid::Uuid;

use crate::auth::public_form::{self, PublicForm};
use crate::domain::validate::SchemaIssue;
use crate::error::AppError;
use crate::mailer::join_email;
use crate::repo::invitations::{self, JoinOutcome};
use crate::routes::invitations::deliver;
use crate::state::AppState;

/// Past this an address is not one anybody is typing. RFC 5321 caps a path at
/// 256 octets; this refuses before the mail library has to.
const MAX_EMAIL_LEN: usize = 254;

/// What the join page shows. A form that is not public, not published, archived
/// or unknown is the same 404.
pub async fn show(
    State(state): State<AppState>,
    Path(form_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = public_form::resolve(&state.db, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok(Json(json!({
        "form_title": form.title,
        "description": form.description,
        "closes_at": form.closes_at,
        "accepting": form.accepting,
        "participant_theme": form.participant_theme,
    })))
}

#[derive(serde::Deserialize)]
pub struct JoinBody {
    pub email: String,
}

/// Emails a link to the address given, when there is one to send.
///
/// The response is the same whether a new invitation was made, an existing
/// one's link was re-sent, or nothing was sent at all -- see
/// [`invitations::join`] for when that is. Answering differently would let
/// anybody ask a public form whether a given address has been invited, or
/// withdrawn.
pub async fn request(
    State(state): State<AppState>,
    Path(form_id): Path<Uuid>,
    Json(body): Json<JoinBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let PublicForm {
        org,
        form_id,
        title,
        accepting,
        ..
    } = public_form::resolve(&state.db, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    // Before anything is written: a closed form has nothing to invite anyone
    // to, and its card would sit on the board for a person who never could.
    if !accepting {
        return Err(AppError::Closed);
    }

    let email = invitations::normalize_email(&body.email);
    // Parsed rather than checked for an `@`. The team's invite form trusts a
    // member; this address is a stranger's input on its way into a mail header.
    if email.len() > MAX_EMAIL_LEN || email.parse::<lettre::Address>().is_err() {
        return Err(AppError::Invalid(vec![SchemaIssue::new(
            "/email",
            "that is not an email address",
        )]));
    }

    match invitations::join(&state.db, &org, form_id, &email).await? {
        JoinOutcome::Send {
            invitation_id,
            secret,
            kind,
        } => {
            deliver(&state, invitation_id, &email, &secret, kind, |link| {
                join_email(&email, &title, link)
            })
            .await?;
        }
        JoinOutcome::Quiet => {
            tracing::info!(form = %form_id, "join request sent nothing");
        }
    }

    Ok(Json(json!({ "ok": true })))
}
