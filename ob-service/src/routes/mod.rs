// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::body::Body;
use axum::extract::DefaultBodyLimit;
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE, HeaderName};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use serde_json::json;

use crate::error::AppError;
use crate::repo::attachments::Attachment;
use crate::state::AppState;

pub mod agent;
pub mod dashboard;
pub mod forms;
pub mod invitations;
pub mod join;
pub mod me;
pub mod nav;
pub mod participant;
pub mod projects;
pub mod search;
pub mod submissions;

/// The whole service lives under `/api`, apart from two health routes; the
/// reverse proxy sends everything else to the React Router server.
///
/// Two credential *trees*, and three credentials:
///   * `/api/*` -- `OrgCtx`, from any of three team credentials: a Clerk
///     session token (cookie or Bearer), a short-lived agent session token,
///     or an `ob_sk_` API key
///   * `/api/p/*` -- `ParticipantCtx`, from a participant cookie or from the
///     short-lived token that browser hands to its assistant
///
/// The three on the first line all name an org and a role and are deliberately
/// interchangeable: a handler asking "which org, which role" gets the same
/// answer whoever is calling, and `ctx.method` records which it was. The
/// participant tree remains disjoint from all of them -- no extractor accepts a
/// participant credential and a team one, because one that did would be the
/// escalation path from participant to org admin.
///
/// `/api/agent/*` is the exception that proves it: those routes take
/// `RequireHuman` and refuse the very credentials they mint. `/api/p/agent/*`
/// is the same exception on the participant side, and submitting, signing out
/// and the file routes sit behind the same guard -- see
/// `RequireHumanParticipant`.
pub fn router(max_upload_bytes: usize) -> Router<AppState> {
    Router::new()
        .route("/", get(health))
        .route("/health", get(health))
        .nest("/api", api(max_upload_bytes))
}

fn api(max_upload_bytes: usize) -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/me", get(me::get_me))
        // Credentials for the Urai agent library. Human-only, by extractor.
        .route("/agent/session-token", post(agent::session_token))
        .route("/agent/keys", get(agent::list_keys).post(agent::create_key))
        .route("/agent/keys/{id}/revoke", post(agent::revoke_key))
        .route("/dashboard", get(dashboard::get_dashboard))
        // What the sidebar draws: pinned and recent forms and projects, in one
        // request because the app shell re-runs its loader on every navigation.
        .route("/nav", get(nav::get_nav))
        .route("/nav/pins/{kind}", put(nav::set_pins))
        // One query, two indexes: form definitions from Postgres and what
        // participants wrote from Urai. POST because the body carries a scope
        // and a form filter, and because a search term does not belong in a
        // URL that ends up in a log.
        .route("/search", post(search::search))
        .route("/submissions", get(submissions::overview))
        .route("/forms", get(forms::list).post(forms::create))
        .route(
            "/forms/{id}",
            get(forms::get).patch(forms::update).delete(forms::delete),
        )
        .route("/forms/{id}/draft", put(forms::save_draft))
        // Conditional logic for the builder's preview, against the draft.
        .route("/forms/{id}/preview", post(forms::preview))
        .route("/forms/{id}/publish", post(forms::publish))
        .route("/forms/{id}/archive", post(forms::archive))
        .route("/forms/{id}/submissions", get(submissions::list))
        .route(
            "/forms/{form_id}/submissions/{submission_id}",
            get(submissions::get),
        )
        .route("/forms/{id}/analytics", get(submissions::analytics))
        .route(
            "/forms/{form_id}/submissions/{submission_id}/attachments/{attachment_id}",
            get(submissions::download_attachment),
        )
        .route("/forms/{id}/export.csv", get(submissions::export_csv))
        .route("/project-templates", get(projects::list_templates))
        .route("/projects", get(projects::list).post(projects::create))
        .route("/projects/{id}", get(projects::get).patch(projects::update))
        .route("/projects/{id}/archive", post(projects::archive))
        .route("/projects/{id}/stages", post(projects::create_stage))
        .route(
            "/projects/{project_id}/stages/{stage_id}",
            patch(projects::update_stage),
        )
        .route(
            "/projects/{project_id}/stages/{stage_id}/archive",
            post(projects::archive_stage),
        )
        .route(
            "/projects/{id}/stage-statuses",
            put(projects::set_stage_statuses),
        )
        // A sibling of stage-statuses rather than `/stages/order`, so a literal
        // segment never has to out-rank the `{stage_id}` route beside it.
        .route("/projects/{id}/stage-order", put(projects::set_stage_order))
        .route("/projects/{id}/labels", post(projects::create_label))
        .route(
            "/projects/{project_id}/labels/{label_id}",
            patch(projects::update_label).delete(projects::delete_label),
        )
        .route("/projects/{id}/forms", post(projects::attach_form))
        .route(
            "/projects/{project_id}/forms/{form_id}",
            delete(projects::detach_form),
        )
        .route(
            "/projects/{project_id}/cards/{card_id}",
            get(projects::get_card).patch(projects::patch_card),
        )
        .route(
            "/projects/{project_id}/cards/{card_id}/move",
            post(projects::move_card),
        )
        .route(
            "/projects/{project_id}/cards/{card_id}/notes",
            post(projects::add_note),
        )
        .route(
            "/projects/{project_id}/cards/{card_id}/notes/{note_id}",
            delete(projects::delete_note),
        )
        .route("/projects/{id}/funnel", get(projects::funnel))
        .route(
            "/projects/{id}/save-as-template",
            post(projects::save_as_template),
        )
        .route(
            "/forms/{id}/invitations",
            get(invitations::list).post(invitations::create),
        )
        .route(
            "/forms/{form_id}/invitations/{invitation_id}/resend",
            post(invitations::resend),
        )
        .route(
            "/forms/{form_id}/invitations/{invitation_id}/revoke",
            post(invitations::revoke),
        )
        .nest("/p", participant_api(max_upload_bytes))
}

/// The participant tree. Cookie-authenticated and disjoint from everything
/// above: no handler here accepts a Clerk credential, and none above accepts a
/// participant cookie.
fn participant_api(max_upload_bytes: usize) -> Router<AppState> {
    Router::new()
        .route("/landing", post(participant::landing))
        .route("/exchange", post(participant::exchange))
        // A public form's join link. No credential: these only ever email a
        // link, so reaching the form still takes an address its owner can open.
        .route("/join/{form_id}", get(join::show).post(join::request))
        .route("/form", get(participant::get_form))
        // PUT is the page writing the document it holds; PATCH is a change
        // described field by field, which is the only safe shape for a writer
        // that does not hold the document -- see the handler.
        .route(
            "/answers",
            put(participant::save).patch(participant::patch_answers),
        )
        // The assistant's credential. Human-only, by extractor, for the reason
        // `/api/agent/session-token` is.
        .route(
            "/agent/session-token",
            post(participant::agent_session_token),
        )
        // The page reporting which conversation the widget opened, so the team
        // can read it later. Human-only as well: it is the browser's widget
        // that knows the thread id, never the agent.
        .route("/assistant/threads", post(participant::record_thread))
        .route("/submit", post(participant::submit))
        .route("/signout", post(participant::sign_out))
        .route(
            "/attachments",
            // The limit is raised only here. Axum's 2 MB default is right for
            // every JSON route, and a body larger than this is refused as it
            // arrives rather than after it has all been read into memory. The
            // slack covers multipart framing, not a bigger file: the exact
            // size is checked again once the part is parsed.
            post(participant::upload_attachment)
                .layer(DefaultBodyLimit::max(max_upload_bytes + 64 * 1024)),
        )
        .route(
            "/attachments/{attachment_id}",
            get(participant::download_attachment).delete(participant::delete_attachment),
        )
}

/// Deliberately does no work: it reports that the process is up and answering,
/// nothing more.
///
/// It touches neither Postgres nor the bucket, and that is the point. Boot
/// refuses to get this far without migrations and storage, so a 200 already
/// implies those succeeded -- while a check that queried the database on every
/// probe would turn a slow query into a killed container and a dropped backend.
async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok" }))
}

/// Streams a stored file back to whoever is allowed to have it.
///
/// Always `attachment`, never `inline`: these bytes came from an untrusted
/// uploader and are served from the application's own origin, so rendering one
/// in the browser would turn an uploaded HTML file into stored XSS. `nosniff`
/// stops the browser from second-guessing the recorded type for the same
/// reason. The filename was sanitised on the way in, which is what makes it
/// safe to put in a header here.
pub async fn attachment_response(
    state: &AppState,
    attachment: &Attachment,
    key: &str,
) -> Result<Response, AppError> {
    let object = state.storage.get(key).await?;

    Ok((
        [
            (CONTENT_TYPE, attachment.content_type.clone()),
            (
                CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"", attachment.filename),
            ),
            (CONTENT_LENGTH, attachment.size_bytes.to_string()),
            (
                HeaderName::from_static("x-content-type-options"),
                "nosniff".to_string(),
            ),
        ],
        Body::from_stream(object.into_stream()),
    )
        .into_response())
}
