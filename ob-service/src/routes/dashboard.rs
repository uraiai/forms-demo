// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::Json;
use axum::extract::State;
use serde_json::json;

use crate::auth::capabilities::{Allow, caps};
use crate::error::AppError;
use crate::repo::{forms, submissions};
use crate::state::AppState;

/// Landing view for the team side.
pub async fn get_dashboard(
    State(state): State<AppState>,
    ctx: Allow<caps::FormRead>,
) -> Result<Json<serde_json::Value>, AppError> {
    let (counts, deadlines, recent) = tokio::try_join!(
        forms::counts(&state.db, &ctx.org),
        forms::upcoming_deadlines(&state.db, &ctx.org, 5),
        submissions::recent(&state.db, &ctx.org, 5),
    )?;

    Ok(Json(json!({
        "counts": counts,
        "upcoming_deadlines": deadlines,
        "recent_submissions": recent,
        "submissions_enabled": true,
    })))
}
