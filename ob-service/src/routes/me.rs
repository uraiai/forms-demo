// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::Json;
use axum::extract::State;

use crate::auth::extract::{OrgCtx, OrgRole};
use crate::auth::ids::{ClerkUserId, OrgId};
use crate::error::AppError;
use crate::repo;
use crate::state::AppState;

#[derive(Debug, serde::Serialize)]
pub struct MeResponse {
    pub clerk_user_id: ClerkUserId,
    pub clerk_org_id: OrgId,
    pub role: OrgRole,
    /// Present mainly to prove the DB round-trip in the walking skeleton.
    pub active_form_count: i64,
}

/// `GET /api/me` -- the slice-0 walking skeleton. It exercises JWKS
/// verification, the org extractor, and a compile-time-checked query in one
/// request, from both the SSR loader and the client loader.
pub async fn get_me(
    State(state): State<AppState>,
    ctx: OrgCtx,
) -> Result<Json<MeResponse>, AppError> {
    let active_form_count = repo::forms::count_active(&state.db, &ctx.org).await?;

    Ok(Json(MeResponse {
        clerk_user_id: ctx.user,
        clerk_org_id: ctx.org,
        role: ctx.role,
        active_form_count,
    }))
}
