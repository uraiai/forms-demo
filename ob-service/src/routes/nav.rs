// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The sidebar's own endpoint.
//!
//! One request rather than four: the app shell's loader runs on every
//! navigation, and a sidebar that cost a forms list, a projects list and a pins
//! read would triple the traffic of moving between two pages.

use axum::Json;
use axum::extract::{Path, State};
use serde_json::{Value, json};

use crate::auth::capabilities::{Allow, Capability, caps};
use crate::auth::extract::OrgCtx;
use crate::domain::validate::SchemaIssue;
use crate::error::AppError;
use crate::repo::nav::{self, PinKind};
use crate::state::AppState;

/// How many unpinned rows a section shows.
///
/// Small on purpose: this is a shortcut back to what you were doing, not a
/// second forms page. Anything longer and the two sections push Team and
/// Settings off the bottom of a laptop screen.
const RECENT_LIMIT: i64 = 5;

/// A person can only keep track of so many favourites, and the list is drawn
/// without a scroller. Past this the answer is the forms page, not a taller
/// sidebar.
const MAX_PINS: usize = 20;

/// `GET /api/nav` -- both sections, pinned first.
pub async fn get_nav(
    State(state): State<AppState>,
    ctx: Allow<caps::FormRead>,
) -> Result<Json<Value>, AppError> {
    Ok(Json(load(&state, &ctx).await?))
}

/// Both sections as one document.
///
/// `FormRead` is what the caller needed to get here; `ProjectRead` is checked
/// on the spot, because the two halves are separately grantable and a caller
/// holding only the first should get the first rather than a 403 for the whole
/// sidebar.
async fn load(state: &AppState, ctx: &OrgCtx) -> Result<Value, AppError> {
    let (pinned_forms, recent_forms) = tokio::try_join!(
        nav::pinned_forms(&state.db, &ctx.org, &ctx.user),
        nav::recent_forms(&state.db, &ctx.org, &ctx.user, RECENT_LIMIT),
    )?;

    let projects = if ctx.can(Capability::ProjectRead) {
        let (pinned, recent) = tokio::try_join!(
            nav::pinned_projects(&state.db, &ctx.org, &ctx.user),
            nav::recent_projects(&state.db, &ctx.org, &ctx.user, RECENT_LIMIT),
        )?;
        json!({ "pinned": pinned, "recent": recent })
    } else {
        json!({ "pinned": [], "recent": [] })
    };

    Ok(json!({
        "forms": { "pinned": pinned_forms, "recent": recent_forms },
        "projects": projects,
    }))
}

#[derive(serde::Deserialize)]
pub struct PinsBody {
    /// The pinned list as it should now be, in order. Pinning, unpinning and
    /// reordering are the same request with a different list.
    ids: Vec<uuid::Uuid>,
}

/// `PUT /api/nav/pins/{kind}` -- rewrite one of the two pinned lists.
///
/// The capability depends on the path rather than the signature, which is the
/// case [`OrgCtx::require`] exists for. It is the *read* capability either way:
/// a pin is a note a member keeps about their own sidebar, not a change to the
/// thing pinned, so someone who may only read a board may still keep one.
///
/// Returns the whole sidebar, so a pin costs one round trip rather than a write
/// followed by a re-read.
pub async fn set_pins(
    State(state): State<AppState>,
    ctx: OrgCtx,
    Path(kind): Path<PinKind>,
    Json(body): Json<PinsBody>,
) -> Result<Json<Value>, AppError> {
    ctx.require(match kind {
        PinKind::Forms => Capability::FormRead,
        PinKind::Projects => Capability::ProjectRead,
    })?;

    if body.ids.len() > MAX_PINS {
        return Err(AppError::Invalid(vec![SchemaIssue::new(
            "/ids",
            format!("at most {MAX_PINS} can be pinned"),
        )]));
    }

    // A duplicate would hit the unique index and surface as a 500, which
    // describes a bug in the caller as though it were one here.
    for (index, id) in body.ids.iter().enumerate() {
        if body.ids[..index].contains(id) {
            return Err(AppError::Invalid(vec![SchemaIssue::new(
                format!("/ids/{index}"),
                "already pinned",
            )]));
        }
    }

    nav::set_pins(&state.db, &ctx.org, &ctx.user, kind, &body.ids).await?;

    // Built by the same function the sidebar loads with, so a pin and a page
    // load can never disagree about what the sidebar contains.
    Ok(Json(load(&state, &ctx).await?))
}
