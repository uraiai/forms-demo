// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Minting and managing the credentials an AI agent presents back to us.
//!
//! Every handler here takes [`RequireHuman`], not `OrgCtx`. A credential that
//! can mint credentials is a credential that never expires: an agent token
//! presented here would renew itself indefinitely, and revoking an API key
//! would not revoke whatever that key had already issued. Managing credentials
//! is a human act, and this is the one place in the service where the *method*
//! of authentication decides the answer rather than the role.
//!
//! Tenant, subject and role always come from the verified context. Nothing in a
//! request body names them, so there is no request an agent could construct
//! that widens its own scope.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use serde_json::json;
use uuid::Uuid;

use crate::auth::agent;
use crate::auth::capabilities::{Allow, caps};
use crate::error::AppError;
use crate::repo::agent_keys;
use crate::state::AppState;

/// Mints a short-lived token for the signed-in member.
///
/// The page hands this to the chat widget as a var and refreshes it before it
/// expires. It is browser-visible by design -- it carries no secret, expires in
/// minutes, and cannot be altered without invalidating the signature. It is a
/// claim this service made about a user, not a key.
pub async fn session_token(
    State(state): State<AppState>,
    ctx: Allow<caps::AgentCredentialManage>,
) -> Result<Json<serde_json::Value>, AppError> {
    let (token, expires_at) =
        agent::mint_session_token(&state.config, &ctx.org, &ctx.user, ctx.role)
            .map_err(AppError::Internal)?;

    Ok(Json(json!({ "token": token, "expires_at": expires_at })))
}

pub async fn list_keys(
    State(state): State<AppState>,
    ctx: Allow<caps::AgentCredentialManage>,
) -> Result<Json<serde_json::Value>, AppError> {
    let keys = agent_keys::list(&state.db, &ctx.org).await?;
    Ok(Json(json!({ "keys": keys })))
}

#[derive(serde::Deserialize)]
pub struct CreateKey {
    pub name: String,
    /// Optional. A key with no expiry is the common case for a workflow that
    /// should keep running; the row is still revocable.
    #[serde(default)]
    pub expires_at: Option<DateTime<Utc>>,
}

/// Creates a key and returns its secret **once**.
///
/// Only the SHA-256 is stored, so this response is the only time the value
/// exists anywhere we control. The caller pastes it into Urai's secret store
/// and never sees it again.
pub async fn create_key(
    State(state): State<AppState>,
    ctx: Allow<caps::AgentCredentialManage>,
    Json(body): Json<CreateKey>,
) -> Result<(StatusCode, Json<serde_json::Value>), AppError> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::Invalid(vec![
            crate::domain::validate::SchemaIssue {
                path: "/name".into(),
                message: "a key needs a name".into(),
            },
        ]));
    }

    // The key acts with the creator's role, captured now. Reading it from Clerk
    // at use time would let a key silently gain admin the day its creator was
    // promoted -- and lose it the day they left, which is a different outage.
    let (key, secret) = agent_keys::create(
        &state.db,
        &ctx.org,
        ctx.user.as_str(),
        name,
        ctx.role.as_str(),
        body.expires_at,
    )
    .await?;

    tracing::info!(key_id = %key.id, org = %ctx.org, "agent api key created");

    Ok((
        StatusCode::CREATED,
        Json(json!({ "key": key, "secret": secret })),
    ))
}

pub async fn revoke_key(
    State(state): State<AppState>,
    ctx: Allow<caps::AgentCredentialManage>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    // Scoped by org, so a key belonging to another tenant is absent rather than
    // forbidden -- the same rule every other resource here follows. An
    // already-revoked key is also absent, which makes revoke idempotent from
    // the caller's side without a second query.
    let key = agent_keys::revoke(&state.db, &ctx.org, id)
        .await?
        .ok_or(AppError::NotFound)?;

    tracing::info!(key_id = %key.id, org = %ctx.org, "agent api key revoked");

    Ok(Json(json!({ "key": key })))
}
