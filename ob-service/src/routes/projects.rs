// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Boards. Everything here is `OrgCtx`-scoped, and every nested handler opens
//! by resolving its project through the org, so a board in another tenant is a
//! 404 rather than a 403.
//!
//! Member-accessible like the rest of `/api`: triaging submissions is the work,
//! not an administrative act.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Json, extract::rejection::JsonRejection};
use serde_json::json;
use uuid::Uuid;

use crate::auth::capabilities::{Allow, caps};
use crate::auth::extract::OrgCtx;
use crate::domain::pipeline::{self, LifecycleStatus};
use crate::domain::validate::SchemaIssue;
use crate::error::AppError;
use crate::repo::cards::{self, Drop, MoveOutcome};
use crate::repo::projects::{self, DetachOutcome};
use crate::state::AppState;

fn invalid(path: &str, message: &str) -> AppError {
    AppError::Invalid(vec![SchemaIssue::new(path, message)])
}

/// `project_labels_name_idx` is `UNIQUE (project_id, lower(name))`, so reusing a
/// name is a unique violation rather than a row. Left alone that reaches the
/// caller as a 500, which describes a bug rather than somebody typing a name
/// they already used -- and the settings UI has no way to check first, because
/// the index is case-insensitive and the catalogue it holds is not.
fn label_name_taken(error: sqlx::Error) -> AppError {
    match &error {
        sqlx::Error::Database(db) if db.constraint() == Some("project_labels_name_idx") => {
            invalid("/name", "a tag with that name already exists")
        }
        _ => AppError::Database(error),
    }
}

/// Resolves a project inside the caller's org, or 404.
async fn scoped(
    state: &AppState,
    ctx: &OrgCtx,
    project_id: Uuid,
) -> Result<projects::Project, AppError> {
    projects::get(&state.db, &ctx.org, project_id)
        .await?
        .ok_or(AppError::NotFound)
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

pub async fn list_templates(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectRead>,
) -> Result<Json<serde_json::Value>, AppError> {
    let templates = projects::list_templates(&state.db, &ctx.org).await?;
    Ok(Json(json!({ "templates": templates })))
}

#[derive(serde::Deserialize)]
pub struct SaveTemplateBody {
    name: String,
    description: Option<String>,
}

pub async fn save_as_template(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<SaveTemplateBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(invalid("/name", "a template needs a name"));
    }

    let template = projects::save_as_template(
        &state.db,
        &ctx.org,
        project_id,
        name,
        body.description.as_deref(),
    )
    .await?
    .ok_or(AppError::NotFound)?;

    Ok(Json(json!({ "template": template })))
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

#[derive(serde::Deserialize)]
pub struct ListQuery {
    #[serde(default)]
    include_archived: bool,
}

pub async fn list(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectRead>,
    Query(q): Query<ListQuery>,
) -> Result<Json<serde_json::Value>, AppError> {
    let projects = projects::list(&state.db, &ctx.org, q.include_archived).await?;
    Ok(Json(json!({ "projects": projects })))
}

#[derive(serde::Deserialize)]
pub struct CreateBody {
    name: String,
    description: Option<String>,
    template_id: Option<Uuid>,
}

pub async fn create(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Json(body): Json<CreateBody>,
) -> Result<Response, AppError> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(invalid("/name", "a board needs a name"));
    }

    let created = projects::create(
        &state.db,
        &ctx.org,
        &ctx.user,
        name,
        body.description.as_deref(),
        body.template_id,
    )
    .await?;

    match created {
        Ok(project) => {
            Ok((StatusCode::CREATED, Json(json!({ "project": project }))).into_response())
        }
        Err(problem) => Err(invalid("/template_id", &problem)),
    }
}

/// The whole board in one payload: its columns, the status mapping that drives
/// the automatic ones, its labels, the forms feeding it, and every card.
pub async fn get(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectRead>,
    Path(project_id): Path<Uuid>,
    Query(q): Query<BoardQuery>,
) -> Result<Json<serde_json::Value>, AppError> {
    let project = scoped(&state, &ctx, project_id).await?;

    let (stages, stage_statuses, labels, forms, cards) = tokio::try_join!(
        projects::stages(&state.db, &ctx.org, project_id),
        projects::stage_statuses(&state.db, &ctx.org, project_id),
        projects::labels(&state.db, &ctx.org, project_id),
        projects::attached_forms(&state.db, &ctx.org, project_id),
        cards::board(&state.db, &ctx.org, project_id, q.form_id),
    )?;

    Ok(Json(json!({
        "project": project,
        "stages": stages,
        "stage_statuses": stage_statuses,
        "labels": labels,
        "forms": forms,
        "cards": cards,
        // The statuses a column may absorb, so the settings UI does not have to
        // hardcode a list that lives in the database's CHECK constraint.
        "lifecycle_statuses": LifecycleStatus::ALL
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>(),
    })))
}

#[derive(serde::Deserialize)]
pub struct BoardQuery {
    form_id: Option<Uuid>,
}

#[derive(serde::Deserialize)]
pub struct UpdateBody {
    name: Option<String>,
    #[serde(default, deserialize_with = "present")]
    description: Option<Option<String>>,
}

/// Serde calls this only when the key is present, so wrapping in `Some` marks
/// presence; `#[serde(default)]` supplies `None` when it is absent.
fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}

pub async fn update(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<UpdateBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let name = body.name.as_deref().map(str::trim);
    if name == Some("") {
        return Err(invalid("/name", "a board needs a name"));
    }

    let project = projects::update_metadata(
        &state.db,
        &ctx.org,
        project_id,
        name,
        body.description
            .as_ref()
            .map(|d| d.as_deref().map(str::trim).filter(|d| !d.is_empty())),
    )
    .await?
    .ok_or(AppError::NotFound)?;

    Ok(Json(json!({ "project": project })))
}

#[derive(serde::Deserialize)]
pub struct ArchiveBody {
    #[serde(default = "yes")]
    archived: bool,
}

fn yes() -> bool {
    true
}

pub async fn archive(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    body: Result<Json<ArchiveBody>, JsonRejection>,
) -> Result<Json<serde_json::Value>, AppError> {
    let archived = body.map(|Json(b)| b.archived).unwrap_or(true);

    let project = projects::set_archived(&state.db, &ctx.org, project_id, archived)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok(Json(json!({ "project": project })))
}

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

#[derive(serde::Deserialize)]
pub struct CreateStageBody {
    name: String,
    description: Option<String>,
}

pub async fn create_stage(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<CreateStageBody>,
) -> Result<Response, AppError> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(invalid("/name", "a column needs a name"));
    }

    let stage = projects::create_stage(
        &state.db,
        &ctx.org,
        project_id,
        name,
        body.description.as_deref(),
    )
    .await?
    .ok_or(AppError::NotFound)?;

    Ok((StatusCode::CREATED, Json(json!({ "stage": stage }))).into_response())
}

#[derive(serde::Deserialize)]
pub struct UpdateStageBody {
    name: Option<String>,
    #[serde(default, deserialize_with = "present")]
    description: Option<Option<String>>,
    position: Option<i32>,
}

pub async fn update_stage(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, stage_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<UpdateStageBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let name = body.name.as_deref().map(str::trim);
    if name == Some("") {
        return Err(invalid("/name", "a column needs a name"));
    }

    let stage = projects::update_stage(
        &state.db,
        &ctx.org,
        project_id,
        stage_id,
        name,
        body.description
            .as_ref()
            .map(|d| d.as_deref().map(str::trim).filter(|d| !d.is_empty())),
        body.position,
    )
    .await?
    .ok_or(AppError::NotFound)?;

    Ok(Json(json!({ "stage": stage })))
}

#[derive(serde::Deserialize)]
pub struct StageOrderBody {
    /// The whole arrangement, left to right. Not one stage's position: see
    /// `repo::projects::set_stage_order`.
    stages: Vec<Uuid>,
}

pub async fn set_stage_order(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<StageOrderBody>,
) -> Result<Response, AppError> {
    for (index, id) in body.stages.iter().enumerate() {
        if body.stages[..index].contains(id) {
            return Err(invalid(
                &format!("/stages/{index}"),
                "a column can only appear once",
            ));
        }
    }

    let outcome = projects::set_stage_order(&state.db, &ctx.org, project_id, &body.stages)
        .await?
        .ok_or(AppError::NotFound)?;

    match outcome {
        projects::ReorderOutcome::Reordered(stages) => {
            Ok(Json(json!({ "stages": stages })).into_response())
        }
        // The same shape a stale card drop returns, and for the same reason: the
        // client is looking at a board that has moved on, so it must reload
        // rather than have its arrangement applied to a different set.
        projects::ReorderOutcome::Stale => Ok((
            StatusCode::CONFLICT,
            Json(json!({ "error": "stale_board" })),
        )
            .into_response()),
    }
}

#[derive(serde::Deserialize)]
pub struct ArchiveStageBody {
    /// Required, not optional: a column being retired still holds cards, and
    /// silently dropping them is never what tidying a board meant.
    move_cards_to: Uuid,
}

pub async fn archive_stage(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, stage_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<ArchiveStageBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    scoped(&state, &ctx, project_id).await?;

    projects::archive_stage(
        &state.db,
        &ctx.org,
        project_id,
        stage_id,
        body.move_cards_to,
        &ctx.user,
    )
    .await?
    .ok_or(AppError::NotFound)?;

    let stages = projects::stages(&state.db, &ctx.org, project_id).await?;
    Ok(Json(json!({ "stages": stages })))
}

#[derive(serde::Deserialize)]
pub struct StageStatusesBody {
    /// The whole arrangement, not a patch. A status absent from this list is
    /// hidden; two entries naming one stage combine into a single column.
    mapping: Vec<StageStatusEntry>,
}

#[derive(serde::Deserialize)]
pub struct StageStatusEntry {
    status: String,
    stage_id: Uuid,
}

pub async fn set_stage_statuses(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<StageStatusesBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    scoped(&state, &ctx, project_id).await?;

    let mut mapping = Vec::with_capacity(body.mapping.len());
    for (index, entry) in body.mapping.iter().enumerate() {
        let Some(status) = LifecycleStatus::parse(&entry.status) else {
            return Err(invalid(
                &format!("/mapping/{index}/status"),
                "not a lifecycle status",
            ));
        };
        if mapping.iter().any(|(seen, _)| *seen == status) {
            return Err(invalid(
                &format!("/mapping/{index}/status"),
                "a status can only be in one column",
            ));
        }
        mapping.push((status, entry.stage_id));
    }

    let updated = projects::set_stage_statuses(&state.db, &ctx.org, project_id, &mapping)
        .await?
        .ok_or(AppError::NotFound)?;

    // The mapping decides where every auto-tracked card belongs, so the whole
    // board has just moved. Hand it back rather than making the client guess.
    let (stages, cards) = tokio::try_join!(
        projects::stages(&state.db, &ctx.org, project_id),
        cards::board(&state.db, &ctx.org, project_id, None),
    )?;

    Ok(Json(json!({
        "stage_statuses": updated,
        "stages": stages,
        "cards": cards,
    })))
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

#[derive(serde::Deserialize)]
pub struct LabelBody {
    name: Option<String>,
    color: Option<String>,
}

pub async fn create_label(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<LabelBody>,
) -> Result<Response, AppError> {
    let name = body.name.as_deref().map(str::trim).unwrap_or_default();
    if name.is_empty() {
        return Err(invalid("/name", "a label needs a name"));
    }
    let color = body.color.as_deref().unwrap_or("gray");
    if !pipeline::is_label_color(color) {
        return Err(invalid("/color", "not a label colour"));
    }

    let label = projects::create_label(&state.db, &ctx.org, project_id, name, color)
        .await
        .map_err(label_name_taken)?
        .ok_or(AppError::NotFound)?;

    Ok((StatusCode::CREATED, Json(json!({ "label": label }))).into_response())
}

pub async fn update_label(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, label_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<LabelBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let name = body.name.as_deref().map(str::trim);
    if name == Some("") {
        return Err(invalid("/name", "a label needs a name"));
    }
    if let Some(color) = body.color.as_deref()
        && !pipeline::is_label_color(color)
    {
        return Err(invalid("/color", "not a label colour"));
    }

    let label = projects::update_label(
        &state.db,
        &ctx.org,
        project_id,
        label_id,
        name,
        body.color.as_deref(),
    )
    .await
    .map_err(label_name_taken)?
    .ok_or(AppError::NotFound)?;

    Ok(Json(json!({ "label": label })))
}

pub async fn delete_label(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, label_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    if projects::delete_label(&state.db, &ctx.org, project_id, label_id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}

// ---------------------------------------------------------------------------
// Forms on a board
// ---------------------------------------------------------------------------

#[derive(serde::Deserialize)]
pub struct AttachBody {
    form_id: Uuid,
}

pub async fn attach_form(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path(project_id): Path<Uuid>,
    Json(body): Json<AttachBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    match projects::attach_form(&state.db, &ctx.org, project_id, body.form_id).await? {
        Ok(backfilled) => {
            let forms = projects::attached_forms(&state.db, &ctx.org, project_id).await?;
            Ok(Json(json!({ "forms": forms, "backfilled": backfilled })))
        }
        Err(problem) => Err(invalid("/form_id", &problem)),
    }
}

#[derive(serde::Deserialize)]
pub struct DetachQuery {
    #[serde(default)]
    discard_cards: bool,
}

pub async fn detach_form(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, form_id)): Path<(Uuid, Uuid)>,
    Query(q): Query<DetachQuery>,
) -> Result<Response, AppError> {
    let outcome = projects::detach_form(&state.db, &ctx.org, project_id, form_id, q.discard_cards)
        .await?
        .ok_or(AppError::NotFound)?;

    match outcome {
        DetachOutcome::Detached => {
            let forms = projects::attached_forms(&state.db, &ctx.org, project_id).await?;
            Ok(Json(json!({ "forms": forms })).into_response())
        }
        // 409 with the counts rather than a bare refusal: the confirmation has
        // to be able to say what would actually be destroyed, and the notes are
        // the part that cannot be rebuilt from the form data.
        DetachOutcome::HasCards { cards, notes } => Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": "form_has_cards",
                "cards": cards,
                "notes": notes,
            })),
        )
            .into_response()),
    }
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

pub async fn get_card(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectRead>,
    Path((project_id, card_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, AppError> {
    scoped(&state, &ctx, project_id).await?;

    let card = cards::get(&state.db, &ctx.org, card_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let (notes, history) = tokio::try_join!(
        cards::notes(&state.db, &ctx.org, card_id),
        cards::transitions(&state.db, &ctx.org, card_id),
    )?;

    Ok(Json(
        json!({ "card": card, "notes": notes, "history": history }),
    ))
}

#[derive(serde::Deserialize)]
pub struct PatchCardBody {
    priority: Option<String>,
    label_ids: Option<Vec<Uuid>>,
    auto_tracked: Option<bool>,
}

pub async fn patch_card(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, card_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<PatchCardBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    scoped(&state, &ctx, project_id).await?;

    if let Some(raw) = body.priority.as_deref() {
        let priority =
            pipeline::Priority::parse(raw).ok_or_else(|| invalid("/priority", "not a priority"))?;
        if !cards::set_priority(&state.db, &ctx.org, card_id, priority).await? {
            return Err(AppError::NotFound);
        }
    }

    if let Some(label_ids) = body.label_ids.as_deref() {
        cards::set_labels(&state.db, &ctx.org, card_id, label_ids)
            .await?
            .ok_or(AppError::NotFound)?;
    }

    // Handing a card back to automatic tracking re-places it immediately, or it
    // would sit where a human left it until the participant's next lifecycle
    // event -- which for somebody who has already submitted is never.
    if let Some(auto_tracked) = body.auto_tracked {
        cards::set_auto_tracked(&state.db, &ctx.org, card_id, auto_tracked)
            .await?
            .ok_or(AppError::NotFound)?;
    }

    let card = cards::get(&state.db, &ctx.org, card_id)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok(Json(json!({ "card": card })))
}

#[derive(serde::Deserialize)]
pub struct MoveBody {
    stage_id: Uuid,
    /// The cards either side of the drop. Neighbours rather than a position:
    /// an integer from a browser is a guess at an ordering it may no longer be
    /// looking at.
    before: Option<Uuid>,
    after: Option<Uuid>,
}

pub async fn move_card(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, card_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<MoveBody>,
) -> Result<Response, AppError> {
    scoped(&state, &ctx, project_id).await?;

    let outcome = cards::move_to(
        &state.db,
        &ctx.org,
        project_id,
        card_id,
        Drop {
            stage_id: body.stage_id,
            before: body.before,
            after: body.after,
        },
        &ctx.user,
    )
    .await?;

    match outcome {
        MoveOutcome::Moved(card) => Ok(Json(json!({ "card": card })).into_response()),
        MoveOutcome::NotOnThisBoard => Err(AppError::NotFound),
        // 409 rather than dropping it somewhere arbitrary: a neighbour moved
        // while this drag was in flight, so the client should re-read and retry.
        MoveOutcome::StaleAnchor => Ok((
            StatusCode::CONFLICT,
            Json(json!({ "error": "stale_anchor" })),
        )
            .into_response()),
    }
}

#[derive(serde::Deserialize)]
pub struct NoteBody {
    body: String,
}

pub async fn add_note(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, card_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<NoteBody>,
) -> Result<Response, AppError> {
    scoped(&state, &ctx, project_id).await?;

    let body = payload.body.trim();
    if body.is_empty() {
        return Err(invalid("/body", "a note needs something in it"));
    }

    let note = cards::add_note(&state.db, &ctx.org, card_id, &ctx.user, body)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok((StatusCode::CREATED, Json(json!({ "note": note }))).into_response())
}

pub async fn delete_note(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectWrite>,
    Path((project_id, card_id, note_id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    scoped(&state, &ctx, project_id).await?;

    if cards::delete_note(&state.db, &ctx.org, card_id, note_id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}

// ---------------------------------------------------------------------------
// Funnel
// ---------------------------------------------------------------------------

/// Two independent blocks, and deliberately so.
///
/// `board` is how the *team* moves work through its columns. `lifecycle` is how
/// *participants* move through the response funnel, summed over the forms
/// feeding this board and computed the way the analytics page computes it.
///
/// Neither is derived from the other, because neither can be: two statuses
/// combined into one column produce a lifecycle change with no stage change and
/// so no transition row, and a card a human has pinned produces none either.
pub async fn funnel(
    State(state): State<AppState>,
    ctx: Allow<caps::ProjectRead>,
    Path(project_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    scoped(&state, &ctx, project_id).await?;

    let (board, forms) = tokio::try_join!(
        projects::stage_metrics(&state.db, &ctx.org, project_id),
        projects::attached_forms(&state.db, &ctx.org, project_id),
    )?;

    let mut lifecycle = Vec::with_capacity(forms.len());
    for form in &forms {
        let funnel = crate::repo::submissions::funnel(&state.db, &ctx.org, form.id).await?;
        lifecycle.push(json!({
            "form_id": form.id,
            "title": form.title,
            "funnel": funnel,
        }));
    }

    Ok(Json(json!({ "board": board, "lifecycle": lifecycle })))
}
