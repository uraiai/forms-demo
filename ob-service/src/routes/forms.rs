// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use serde_json::json;
use uuid::Uuid;

use crate::auth::capabilities::{Allow, Capability, caps};
use crate::domain::answer::{self, AnswerMap};
use crate::domain::logic;
use crate::domain::schema::FormSchema;
use crate::domain::validate::{SchemaIssue, validate_publishable, validate_structure};
use crate::error::AppError;
use crate::repo::forms::{self, DraftSave, Form, FormVersion};
use crate::state::AppState;

#[derive(serde::Deserialize)]
pub struct ListQuery {
    #[serde(default)]
    include_archived: bool,
}

pub async fn list(
    State(state): State<AppState>,
    ctx: Allow<caps::FormRead>,
    Query(q): Query<ListQuery>,
) -> Result<Json<serde_json::Value>, AppError> {
    let forms = forms::list(&state.db, &ctx.org, q.include_archived).await?;
    Ok(Json(json!({ "forms": forms })))
}

#[derive(serde::Deserialize)]
pub struct CreateForm {
    pub title: String,
}

pub async fn create(
    State(state): State<AppState>,
    ctx: Allow<caps::FormWrite>,
    Json(body): Json<CreateForm>,
) -> Result<Response, AppError> {
    let title = body.title.trim();
    if title.is_empty() {
        return Err(AppError::Invalid(vec![SchemaIssue {
            path: "/title".into(),
            message: "a form needs a title".into(),
        }]));
    }

    let (form, draft) = forms::create(
        &state.db,
        &ctx.org,
        &ctx.user,
        title,
        &FormSchema::default(),
    )
    .await?;

    Ok((StatusCode::CREATED, Json(detail(form, None, Some(draft)))).into_response())
}

/// The builder's read: the form, its live version if any, and the draft it is
/// editing.
pub async fn get(
    State(state): State<AppState>,
    ctx: Allow<caps::FormRead>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = forms::get(&state.db, &ctx.org, id)
        .await?
        .ok_or(AppError::NotFound)?;

    let published = match form.published_version_id {
        Some(vid) => forms::get_version(&state.db, &ctx.org, id, vid).await?,
        None => None,
    };
    let draft = forms::current_draft(&state.db, &ctx.org, id).await?;

    Ok(Json(detail(form, published, draft)))
}

#[derive(serde::Deserialize)]
pub struct PreviewAnswers {
    #[serde(default)]
    pub answers: AnswerMap,
}

/// Evaluates conditional logic for the builder's preview.
///
/// Against the **draft** where there is one, so a designer sees the conditions
/// they are editing rather than the ones already published. Nothing is stored
/// and no submission exists: this is the same evaluator the participant path
/// uses, pointed at a schema and an answer map that live only in the previewing
/// tab. Answers are validated as a draft would be, so a preview shows the same
/// field issues a participant would see, without `required` biting.
pub async fn preview(
    State(state): State<AppState>,
    ctx: Allow<caps::FormRead>,
    Path(id): Path<Uuid>,
    Json(body): Json<PreviewAnswers>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = forms::get(&state.db, &ctx.org, id)
        .await?
        .ok_or(AppError::NotFound)?;

    // Draft first: it is what is being designed. Falling back to the published
    // version means preview still works right after a publish, when the next
    // draft has not been opened yet.
    let version = match forms::current_draft(&state.db, &ctx.org, id).await? {
        Some(draft) => Some(draft),
        None => match form.published_version_id {
            Some(vid) => forms::get_version(&state.db, &ctx.org, id, vid).await?,
            None => None,
        },
    }
    .ok_or(AppError::NotFound)?;

    let schema: FormSchema = serde_json::from_value(version.schema)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("stored schema is unreadable: {e}")))?;

    let evaluation = logic::evaluate(
        &schema,
        &body.answers,
        &logic::Meta {
            now: chrono::Utc::now(),
            // A preview has no participant, so the designer stands in for one.
            // Named rather than blank, so a condition on the address is
            // visibly exercised rather than silently false.
            email: ctx.user.as_str(),
            opens_at: form.opens_at,
            closes_at: form.closes_at,
        },
    );

    let mut issues = answer::validate(&schema, &body.answers, false, &evaluation);
    issues.extend(evaluation.issues.clone());

    Ok(Json(json!({
        "logic": evaluation,
        "issues": issues,
        "watched": logic::watched(&schema),
    })))
}

#[derive(serde::Deserialize)]
pub struct SaveDraft {
    pub schema: FormSchema,
    /// Revision the client last saw. Omitted when opening the first draft after
    /// a publish, where there is nothing to conflict with.
    pub expected_revision: Option<i64>,
}

/// Whole-document save. Structural validation only -- a half-built form with an
/// empty label has to be saveable or the builder cannot be used.
pub async fn save_draft(
    State(state): State<AppState>,
    ctx: Allow<caps::FormWrite>,
    Path(id): Path<Uuid>,
    Json(body): Json<SaveDraft>,
) -> Result<Response, AppError> {
    let issues = validate_structure(&body.schema);
    if !issues.is_empty() {
        return Err(AppError::Invalid(issues));
    }

    let saved = forms::save_draft(
        &state.db,
        &ctx.org,
        id,
        &body.schema,
        body.expected_revision,
    )
    .await?
    .ok_or(AppError::NotFound)?;

    match saved {
        DraftSave::Saved(v) => Ok(Json(json!({ "draft": version_json(&v) })).into_response()),
        // 409 rather than a silent overwrite: someone else saved in between and
        // the client is holding a stale document.
        DraftSave::Conflict { current_revision } => Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": "revision_conflict",
                "current_revision": current_revision,
            })),
        )
            .into_response()),
    }
}

pub async fn publish(
    State(state): State<AppState>,
    ctx: Allow<caps::FormPublish>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = forms::get(&state.db, &ctx.org, id)
        .await?
        .ok_or(AppError::NotFound)?;

    let draft = forms::current_draft(&state.db, &ctx.org, id)
        .await?
        .ok_or_else(|| {
            AppError::Invalid(vec![SchemaIssue {
                path: "/".into(),
                message: "there are no unpublished changes".into(),
            }])
        })?;

    let schema: FormSchema = serde_json::from_value(draft.schema.clone())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("stored draft is unreadable: {e}")))?;

    let issues = validate_publishable(&schema);
    if !issues.is_empty() {
        return Err(AppError::Invalid(issues));
    }

    let published = forms::publish_draft(&state.db, &ctx.org, id, &schema, draft.id).await?;
    let form = forms::get(&state.db, &ctx.org, form.id)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok(Json(detail(form, Some(published), None)))
}

/// `Option<Option<T>>` on the nullable fields distinguishes an absent key from
/// an explicit `null`, so the client can clear a deadline as well as set one.
#[derive(serde::Deserialize)]
pub struct UpdateForm {
    pub title: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub description: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub opens_at: Option<Option<DateTime<Utc>>>,
    #[serde(default, deserialize_with = "present")]
    pub closes_at: Option<Option<DateTime<Utc>>>,
    /// Access settings. Plain `Option`: neither can be cleared, only set.
    pub is_public: Option<bool>,
    pub participant_assistant: Option<bool>,
    /// An unknown palette fails here, as a 422, rather than at the CHECK.
    pub participant_theme: Option<forms::ParticipantTheme>,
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
    ctx: Allow<caps::FormWrite>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateForm>,
) -> Result<Json<Form>, AppError> {
    // Checked from the body because one PATCH carries both kinds of change: a
    // title edit needs only `FormWrite`, and an agent may make one.
    // The theme is not among them: it changes how the pages look, not who
    // reaches them, so `FormWrite` covers it like the title.
    if body.is_public.is_some() || body.participant_assistant.is_some() {
        ctx.require(Capability::FormAccessManage)?;
    }

    let title = match body.title.as_deref().map(str::trim) {
        Some("") => {
            return Err(AppError::Invalid(vec![SchemaIssue {
                path: "/title".into(),
                message: "a form needs a title".into(),
            }]));
        }
        other => other.map(str::to_string),
    };

    let form = forms::update_metadata(
        &state.db,
        &ctx.org,
        id,
        forms::MetadataPatch {
            title,
            description: body.description,
            opens_at: body.opens_at,
            closes_at: body.closes_at,
            is_public: body.is_public,
            participant_assistant: body.participant_assistant,
            participant_theme: body.participant_theme,
        },
    )
    .await?
    .ok_or(AppError::NotFound)?;

    Ok(Json(form))
}

#[derive(serde::Deserialize)]
pub struct ArchiveForm {
    #[serde(default = "yes")]
    pub archived: bool,
}

fn yes() -> bool {
    true
}

pub async fn archive(
    State(state): State<AppState>,
    ctx: Allow<caps::FormArchive>,
    Path(id): Path<Uuid>,
    Json(body): Json<ArchiveForm>,
) -> Result<Json<Form>, AppError> {
    let form = forms::set_archived(&state.db, &ctx.org, id, &ctx.user, body.archived)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok(Json(form))
}

#[derive(serde::Deserialize)]
pub struct DeleteQuery {
    /// Confirms that the board cards this form feeds may go with it.
    #[serde(default)]
    discard_cards: bool,
}

/// Deletes a form for good, provided nobody has started it.
///
/// Archive is still the right answer for a form that has been used: it keeps
/// the responses and the version history, both of which this removes. The two
/// refusals differ deliberately — submissions are a hard stop, cards are a
/// confirmation, because cards can be rebuilt from the invitations and answers
/// cannot be rebuilt from anything.
pub async fn delete(
    State(state): State<AppState>,
    ctx: Allow<caps::FormDelete>,
    Path(id): Path<Uuid>,
    Query(q): Query<DeleteQuery>,
) -> Result<Response, AppError> {
    let outcome = forms::delete(&state.db, &ctx.org, id, q.discard_cards)
        .await?
        .ok_or(AppError::NotFound)?;

    match outcome {
        forms::DeleteOutcome::Deleted => Ok(StatusCode::NO_CONTENT.into_response()),
        forms::DeleteOutcome::HasSubmissions { submissions } => Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": "form_has_submissions",
                "submissions": submissions,
            })),
        )
            .into_response()),
        forms::DeleteOutcome::HasCards { cards, notes } => Ok((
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

fn version_json(v: &FormVersion) -> serde_json::Value {
    json!({
        "id": v.id,
        "version": v.version,
        "revision": v.revision,
        "schema": v.schema,
        "published_at": v.published_at,
    })
}

fn detail(
    form: Form,
    published: Option<FormVersion>,
    draft: Option<FormVersion>,
) -> serde_json::Value {
    json!({
        "form": form,
        "published_version": published.as_ref().map(version_json),
        "draft": draft.as_ref().map(version_json),
    })
}
