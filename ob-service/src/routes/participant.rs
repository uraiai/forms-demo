// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! `/api/p/*` -- the participant tree.
//!
//! Authenticated only by the participant cookie. No handler here takes an
//! `OrgCtx`, and nothing in the request body is trusted to name a form,
//! submission or org: all three come from the session row.

use axum::Json;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::HeaderMap;
use axum::http::header::{SET_COOKIE, USER_AGENT};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::net::IpAddr;
use uuid::Uuid;

use crate::auth::participant::{
    ParticipantCtx, RequireHumanParticipant, clearing_cookie, cookie_header,
};
use crate::auth::participant_agent;
use crate::domain::answer::{self, Answer, AnswerMap};
use crate::domain::logic;
use crate::domain::rollover;
use crate::domain::schema::FormSchema;
use crate::domain::upload;
use crate::domain::validate::SchemaIssue;
use crate::error::AppError;
use crate::repo::{attachments, knowledge, participants};
use crate::state::AppState;

#[derive(serde::Deserialize)]
pub struct TokenBody {
    pub token: String,
}

/// What the landing page shows before anything is exchanged.
///
/// Read-only on purpose: email scanners prefetch links, so opening one must not
/// consume it or mark it opened.
pub async fn landing(
    State(state): State<AppState>,
    Json(body): Json<TokenBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let landing = participants::landing(&state.db, &body.token)
        .await?
        .ok_or(AppError::NotFound)?;

    Ok(Json(json!({
        "email": landing.email,
        "form_title": landing.form_title,
        "already_submitted": landing.already_submitted,
        "accepting": landing.accepting,
        "participant_theme": landing.participant_theme,
    })))
}

/// Exchanges the emailed token for a session cookie. A POST, so a scanner's GET
/// cannot trigger it.
pub async fn exchange(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<TokenBody>,
) -> Result<Response, AppError> {
    let expires_at =
        crate::repo::invitations::session_expiry(state.config.participant_session_days);
    let user_agent = headers.get(USER_AGENT).and_then(|v| v.to_str().ok());

    let cookie = participants::exchange(
        &state.db,
        &body.token,
        expires_at,
        client_ip(&headers),
        user_agent,
    )
    .await?
    // Identical response for unknown, revoked and unpublished, so probing a
    // token learns nothing.
    .ok_or(AppError::Unauthorized)?;

    let secure = state.config.public_base_url.starts_with("https://");
    let header = cookie_header(&cookie, state.config.participant_session_days, secure);

    Ok(([(SET_COOKIE, header)], Json(json!({ "ok": true }))).into_response())
}

/// The form to fill, plus whatever has been saved so far.
pub async fn get_form(
    State(state): State<AppState>,
    ParticipantCtx { session, .. }: ParticipantCtx,
) -> Result<Json<serde_json::Value>, AppError> {
    let answers = participants::load_answers(&state.db, session.submission_id).await?;
    // Before anything is served, not after: whatever version this settles on is
    // the one they see, autosave against and submit against.
    let session = roll_forward(&state, session, &answers).await?;
    let schema = participants::schema_for(&state.db, session.form_version_id).await?;
    // A file answer stores attachment ids; the page needs their names.
    let attachments = attachments::list_for_submission(&state.db, session.submission_id).await?;
    // Markdown, rendered by the page -- the same text the builder and the
    // preview show, which participants were not being sent at all.
    let description = participants::form_description(&state.db, session.form_id).await?;

    let accepting =
        participants::accepting(&session.form_status, session.opens_at, session.closes_at);
    let editable = accepting
        && (session.submission_status == "in_progress" || session.allow_edit_after_submit);

    let logic = evaluate(&schema, &answers, &session);

    Ok(Json(json!({
        "email": session.email,
        "form_title": session.form_title,
        "description": description,
        "schema": schema,
        "answers": answers,
        "logic": logic,
        // Which answers some condition reads. The page flushes its autosave
        // immediately for these rather than waiting out the debounce, so a
        // radio that reveals six questions feels instant.
        "watched": logic::watched(&schema),
        "status": session.submission_status,
        "accepting": accepting,
        "editable": editable,
        "closes_at": session.closes_at,
        "attachments": attachments,
        // Where they had got to, for a paged form. Never validated here: a
        // section id that no longer opens a page is ignored by the page, and a
        // resume hint must not be able to keep somebody out of their own form.
        "resume_page": session.resume_section_id,
        // Whether this form offers the assistant. The deployment still has to
        // have one configured; the page checks that half.
        "assistant_enabled": session.participant_assistant,
        "participant_theme": session.participant_theme,
    })))
}

/// Puts an unfinished draft on the newest published version when that costs the
/// participant nothing.
///
/// An author who fixes a label, adds a condition or turns the form into pages
/// expects the people they have already invited to see it. They keep filling in
/// the version they started only when moving would cost them an answer -- see
/// `domain::rollover` for what "cost" means.
///
/// Nothing here can fail the request. A form that will not roll is a form that
/// still works; being unable to move somebody forward is never a reason to
/// refuse to show them their form.
async fn roll_forward(
    state: &AppState,
    session: participants::ParticipantSession,
    answers: &AnswerMap,
) -> Result<participants::ParticipantSession, AppError> {
    let Some(latest) = session.published_version_id else {
        return Ok(session);
    };
    if latest == session.form_version_id || session.submission_status != "in_progress" {
        return Ok(session);
    }

    let next = participants::schema_for(&state.db, latest).await?;
    if let Err(blocked) = rollover::carries(&next, answers) {
        // Worth a line: from the team side this is why somebody is still being
        // asked last week's questions, and there is nothing in the data that
        // says so.
        tracing::info!(
            submission = %session.submission_id,
            field = %blocked.field_id,
            reason = blocked.reason.as_str(),
            "draft stays on its version",
        );
        return Ok(session);
    }

    let mut session = session;
    if participants::repin(&state.db, session.submission_id, latest).await? {
        tracing::info!(submission = %session.submission_id, "draft rolled onto the current version");
        session.form_version_id = latest;
    }
    Ok(session)
}

/// Builds the expression context from the session and evaluates one version.
fn evaluate(
    schema: &FormSchema,
    answers: &AnswerMap,
    session: &participants::ParticipantSession,
) -> logic::Evaluation {
    logic::evaluate(
        schema,
        answers,
        &logic::Meta {
            now: Utc::now(),
            email: &session.email,
            opens_at: session.opens_at,
            closes_at: session.closes_at,
        },
    )
}

#[derive(serde::Deserialize)]
pub struct SaveAnswers {
    pub answers: AnswerMap,
    /// Section id opening the page the participant is on, when the form is
    /// paged. Absent from a single-page client, which is why the write
    /// coalesces rather than overwrites.
    #[serde(default)]
    pub page: Option<String>,
}

/// Autosave. Validates shape but not completeness -- a half-filled form must
/// save, or the participant loses work every time they pause.
pub async fn save(
    State(state): State<AppState>,
    ParticipantCtx { session, .. }: ParticipantCtx,
    Json(body): Json<SaveAnswers>,
) -> Result<Json<serde_json::Value>, AppError> {
    guard_writable(&session)?;

    let schema = participants::schema_for(&state.db, session.form_version_id).await?;
    let logic = evaluate(&schema, &body.answers, &session);

    let mut issues = answer::validate(&schema, &body.answers, false, &logic);
    issues.extend(check_attachments(&state, &session, &body.answers).await?);
    if !issues.is_empty() {
        return Err(AppError::Invalid(issues));
    }

    // The hidden set is recomputed from the answers being written, in the same
    // statement, so the two columns can never disagree. It is never taken from
    // the request: a client that could supply it could hide a required question
    // and submit an empty form.
    participants::save_answers(
        &state.db,
        session.submission_id,
        &body.answers,
        &logic.hidden,
        body.page.as_deref(),
    )
    .await?;

    // Returned rather than fetched separately -- this is already the round trip
    // the page makes on every change, and it is the same evaluation that will
    // be authoritative at submit, so the two cannot drift.
    Ok(Json(json!({ "saved": true, "logic": logic })))
}

#[derive(serde::Deserialize)]
pub struct PatchAnswers {
    /// Answers to write, keyed by field id. Absent fields are left alone.
    #[serde(default)]
    pub set: AnswerMap,
    /// Field ids to unanswer. A skip is an absence, not a blank, so clearing
    /// removes the key rather than writing an empty value.
    #[serde(default)]
    pub clear: Vec<String>,
}

/// Autosave, expressed as a change rather than as the whole document.
///
/// The page sends the whole map because it holds the whole map; the assistant
/// holds nothing and touches two fields out of forty, so a whole-document PUT
/// from it would erase whatever the participant typed while it was thinking.
/// Read-modify-write here means the assistant can only ever change what it
/// names -- and what it does not name is whatever the participant last saved,
/// read a moment ago rather than remembered from the start of the turn.
///
/// Validation, evaluation and persistence are `save`'s, unchanged: a merged
/// document is a document, and it is checked as one before anything is written.
pub async fn patch_answers(
    State(state): State<AppState>,
    ParticipantCtx { session, method }: ParticipantCtx,
    Json(body): Json<PatchAnswers>,
) -> Result<Json<serde_json::Value>, AppError> {
    guard_writable(&session)?;

    let set_count = body.set.len();
    let mut answers = participants::load_answers(&state.db, session.submission_id).await?;
    for (field_id, answer) in body.set {
        answers.insert(field_id, answer);
    }
    for field_id in &body.clear {
        answers.remove(field_id);
    }

    let schema = participants::schema_for(&state.db, session.form_version_id).await?;
    let logic = evaluate(&schema, &answers, &session);

    let mut issues = answer::validate(&schema, &answers, false, &logic);
    issues.extend(check_attachments(&state, &session, &answers).await?);
    if !issues.is_empty() {
        return Err(AppError::Invalid(issues));
    }

    participants::save_answers(
        &state.db,
        session.submission_id,
        &answers,
        &logic.hidden,
        // Never from here. Where somebody has got to is a fact about the person
        // reading the form, and the assistant is not turning the pages.
        None,
    )
    .await?;

    // The audit line for "did they write that, or did their assistant" -- the
    // first question anyone asks of an answer that turns out to be wrong.
    tracing::info!(
        method = method.as_str(),
        submission = %session.submission_id,
        set = set_count,
        cleared = body.clear.len(),
        "participant answers patched"
    );

    // The merged document goes back, so the caller need not guess what it now
    // holds -- and so an assistant can read what it just wrote in the words the
    // participant will see, rather than in the words it sent.
    Ok(Json(
        json!({ "saved": true, "logic": logic, "answers": answers }),
    ))
}

/// Mints a short-lived token for this participant's assistant.
///
/// Human-only, like its team-side counterpart: a credential that can mint
/// credentials never expires. It names the session it was minted from -- never
/// anything in the request -- so there is no body that could ask for somebody
/// else's.
///
/// `chat_user_id` goes back with it because the widget needs an id to file this
/// person's conversations under, and the obvious candidates are all things
/// somebody else might know.
pub async fn agent_session_token(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
) -> Result<Json<serde_json::Value>, AppError> {
    // Not minted at all rather than minted and then refused, so a page that
    // asks anyway gets a plain answer instead of a chat that fails later.
    if !session.participant_assistant {
        return Err(AppError::Forbidden);
    }

    let (token, expires_at) =
        participant_agent::mint_session_token(&state.config, session.session_id)
            .map_err(AppError::Internal)?;

    Ok(Json(json!({
        "token": token,
        "expires_at": expires_at,
        "chat_user_id": participant_agent::chat_user_id(&state.config, session.submission_id),
    })))
}

#[derive(serde::Deserialize)]
pub struct RecordThread {
    pub thread_id: String,
}

/// Remembers a conversation this participant had with their assistant, so the
/// team can read it beside their answers.
///
/// The page calls this whenever the widget opens a thread -- created, restored
/// or picked from the switcher -- rather than only on creation, so a
/// conversation that predates this endpoint is recorded the next time its
/// owner comes back to it. Repeats are no-ops.
///
/// Human-only: the id comes from the widget in the participant's own browser,
/// and nothing the assistant does needs to name a thread. Allowed on a closed
/// form, because the chat still is.
pub async fn record_thread(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
    Json(body): Json<RecordThread>,
) -> Result<Json<serde_json::Value>, AppError> {
    if !session.participant_assistant {
        return Err(AppError::Forbidden);
    }
    if !valid_thread_id(&body.thread_id) {
        return Err(AppError::Invalid(vec![SchemaIssue::new(
            "/thread_id",
            "not a thread id",
        )]));
    }

    let recorded = participants::record_thread(&state.db, &session, &body.thread_id).await?;
    if !recorded {
        tracing::warn!(
            submission = %session.submission_id,
            "assistant thread not recorded: submission is at its thread limit"
        );
    }
    Ok(Json(json!({ "recorded": recorded })))
}

/// Shape only. Whether the thread is this participant's is Urai's
/// check, made when the team's viewer asks for it under this submission's chat
/// id -- see the `submission_threads` migration.
fn valid_thread_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Submit. Here `required` finally bites, and the answers are exploded into
/// `submission_answers` in the same transaction.
pub async fn submit(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
    Json(body): Json<SaveAnswers>,
) -> Result<Json<serde_json::Value>, AppError> {
    guard_writable(&session)?;

    let schema = participants::schema_for(&state.db, session.form_version_id).await?;
    let logic = evaluate(&schema, &body.answers, &session);

    let mut issues = answer::validate(&schema, &body.answers, true, &logic);
    issues.extend(logic.issues.clone());
    issues.extend(check_attachments(&state, &session, &body.answers).await?);
    if !issues.is_empty() {
        return Err(AppError::Invalid(issues));
    }

    // Answers to questions this respondent was never asked stay in the draft
    // and stop here: they never reach `submission_answers`, so they never reach
    // the responses table, the analytics or the export.
    let rows = answer::explode(&schema, &body.answers, &logic);
    participants::submit(&state.db, &session, &body.answers, &rows, &logic.hidden).await?;

    // The answers document, which is what makes the team-side chat useful on
    // the majority of responses -- the ones with no attachment at all. Only at
    // submit: a draft is still being typed, and indexing one would let the chat
    // quote an answer its author had not finished writing.
    if state.urai.is_some()
        && let Err(e) = knowledge::enqueue(
            &state.db,
            "put_answers",
            Some(session.submission_id),
            None,
            None,
        )
        .await
    {
        // Their submission is stored and that is what the request was for.
        // Losing this costs a response the chat cannot read, which is worth a
        // log and not worth a failure.
        tracing::warn!(error = ?e, "could not queue the answers document");
    }

    Ok(Json(json!({ "submitted": true })))
}

/// Ends the session on the server as well as clearing the cookie, so signing
/// out on a shared machine really does revoke access.
pub async fn sign_out(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
) -> Result<Response, AppError> {
    participants::end_session(&state.db, session.session_id).await?;

    let secure = state.config.public_base_url.starts_with("https://");
    Ok((
        [(SET_COOKIE, clearing_cookie(secure))],
        Json(json!({ "ok": true })),
    )
        .into_response())
}

/// The client address, for the owner-facing "opened from N devices" signal.
///
/// Taken from `X-Forwarded-For` rather than the socket: this service always sits
/// behind a reverse proxy, where the peer address is the proxy. That makes the
/// value only as trustworthy as the proxy -- fine for an informational signal,
/// and it is never used for an access decision.
fn client_ip(headers: &HeaderMap) -> Option<IpAddr> {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .and_then(|v| v.trim().parse().ok())
}

/// `forms.closes_at` and `status` are the single authority on whether writes
/// are allowed; the session and invitation only govern the credential.
fn guard_writable(session: &participants::ParticipantSession) -> Result<(), AppError> {
    if !participants::accepting(&session.form_status, session.opens_at, session.closes_at) {
        return Err(AppError::Closed);
    }
    if session.submission_status == "submitted" && !session.allow_edit_after_submit {
        return Err(AppError::Closed);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Attachments.
//
// Bytes go through this service rather than browser-to-store directly, so this
// is the single place that decides whether a file may be written at all: the
// form's window, the question's own `accept` / `max_size_bytes` / `max_files`,
// and the deployment's ceiling are all checked here, before anything is stored.
// ---------------------------------------------------------------------------

#[derive(serde::Deserialize)]
pub struct AttachmentQuery {
    /// Which question the file answers. Checked against the participant's own
    /// pinned version, so it cannot name a field they were never served.
    pub field_id: String,
}

pub async fn upload_attachment(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
    Query(query): Query<AttachmentQuery>,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, AppError> {
    guard_writable(&session)?;

    let schema = participants::schema_for(&state.db, session.form_version_id).await?;
    // Absent and "not a file question" are the same answer: a client asking to
    // attach a file to a date question is confused past helping.
    let rules = upload::file_rules(&schema, &query.field_id).ok_or(AppError::NotFound)?;

    // A question logic is not asking cannot receive a file. This path writes
    // `submissions.answers` directly rather than going through
    // `answer::validate`, so without this check the bytes would be stored, the
    // hidden set would not be recomputed, and at submit the attachment would be
    // orphaned -- referenced by no row anyone can read. Absent and "not being
    // asked" read the same to a client, as everywhere else here.
    let answers = participants::load_answers(&state.db, session.submission_id).await?;
    if evaluate(&schema, &answers, &session).is_hidden(&query.field_id) {
        return Err(AppError::NotFound);
    }

    let mut file = None;
    while let Some(field) = multipart.next_field().await.map_err(multipart_error)? {
        if field.name() != Some("file") {
            continue;
        }
        let filename = upload::sanitize_filename(field.file_name().unwrap_or_default());
        let content_type = field
            .content_type()
            .unwrap_or("application/octet-stream")
            .to_string();
        let bytes = field.bytes().await.map_err(multipart_error)?;
        file = Some((filename, content_type, bytes));
        break;
    }

    let Some((filename, content_type, bytes)) = file else {
        return Err(AppError::Invalid(vec![SchemaIssue::new(
            format!("/{}", query.field_id),
            "no file was attached to the request",
        )]));
    };

    // Against storage, not against whatever the client believes it has.
    let already =
        attachments::count_for_field(&state.db, session.submission_id, &query.field_id).await?;

    if let Some(issue) = upload::check_upload(
        &rules,
        &query.field_id,
        &filename,
        &content_type,
        bytes.len(),
        already,
        state.config.max_upload_bytes,
    ) {
        return Err(AppError::Invalid(vec![issue]));
    }

    let id = Uuid::new_v4();
    let key = attachments::storage_key(
        &session.clerk_org_id,
        session.form_id,
        session.submission_id,
        id,
        &filename,
    );
    let checksum = Sha256::digest(&bytes);
    let size = bytes.len() as i64;

    // Object first, row second. A failure between the two leaves an
    // unreferenced object, which costs storage; the other order would leave a
    // row whose download 404s, which costs trust.
    state
        .storage
        .put(&key, &content_type, bytes.to_vec())
        .await?;

    // Decided here, before the row exists, because the row is what carries the
    // answer: `pending` queues the push, `skipped` records a type Urai has no
    // reader for, and `None` means the feature is off and nobody looked. The
    // response page shows the difference, so a reviewer is never left assuming
    // the chat has read a file it was never sent.
    let indexing = match &state.urai {
        None => attachments::Indexing {
            status: None,
            reason: None,
        },
        Some(_) if crate::urai::indexable(&filename, &content_type) => attachments::Indexing {
            status: Some("pending"),
            reason: None,
        },
        Some(_) => attachments::Indexing {
            status: Some("skipped"),
            reason: Some("unsupported_file_type"),
        },
    };

    let attachment = match attachments::insert(
        &state.db,
        session.submission_id,
        session.form_id,
        &session.clerk_org_id,
        &query.field_id,
        id,
        &key,
        &filename,
        &content_type,
        size,
        &checksum,
        indexing,
    )
    .await
    {
        Ok(attachment) => attachment,
        Err(e) => {
            // Best effort: the row is what makes the object reachable, so an
            // object with no row is already invisible either way.
            if let Err(cleanup) = state.storage.delete(&key).await {
                tracing::warn!(error = ?cleanup, key, "could not remove orphaned object");
            }
            return Err(e.into());
        }
    };

    let answer =
        attachments::attach_to_draft(&state.db, session.submission_id, &query.field_id, id).await?;

    Ok(Json(json!({ "attachment": attachment, "answer": answer })))
}

/// Removes an attachment, and with it the reference in the draft.
pub async fn delete_attachment(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
    Path(attachment_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    guard_writable(&session)?;

    let (key, field_id) =
        attachments::delete_for_participant(&state.db, session.submission_id, attachment_id)
            .await?
            .ok_or(AppError::NotFound)?;

    let answer =
        attachments::detach_from_draft(&state.db, session.submission_id, &field_id, attachment_id)
            .await?;

    if let Err(e) = state.storage.delete(&key).await {
        // The row is already gone, so the file is unreachable regardless. Worth
        // a log, not worth failing the request the participant is waiting on.
        tracing::warn!(error = ?e, key, "could not delete stored object");
    }

    Ok(Json(json!({ "field_id": field_id, "answer": answer })))
}

/// Lets a participant open what they attached. Their own session scopes it, so
/// there is no id here that could name somebody else's file.
pub async fn download_attachment(
    State(state): State<AppState>,
    RequireHumanParticipant(ParticipantCtx { session, .. }): RequireHumanParticipant,
    Path(attachment_id): Path<Uuid>,
) -> Result<Response, AppError> {
    let (attachment, key) =
        attachments::for_participant(&state.db, session.submission_id, attachment_id)
            .await?
            .ok_or(AppError::NotFound)?;

    crate::routes::attachment_response(&state, &attachment, &key).await
}

/// Checks that every file answer names an attachment this submission owns, for
/// that question.
///
/// `Answer::File` is the one answer type whose value is a foreign key rather
/// than a literal, so it is the one type a client could otherwise use to point
/// at somebody else's row. The database FK stops a *dangling* id at submit;
/// this stops a *valid but not theirs* one, and reports it as a field issue
/// rather than a constraint violation.
async fn check_attachments(
    state: &AppState,
    session: &participants::ParticipantSession,
    answers: &AnswerMap,
) -> Result<Vec<SchemaIssue>, AppError> {
    let has_files = answers.values().any(|a| matches!(a, Answer::File { .. }));
    if !has_files {
        return Ok(Vec::new());
    }

    let owned = attachments::owned_ids(&state.db, session.submission_id).await?;
    let mut issues = Vec::new();

    for (field_id, answer) in answers {
        let Answer::File { value } = answer else {
            continue;
        };
        for id in value {
            let mine = owned
                .iter()
                .any(|(owned_id, owned_field)| owned_id == id && owned_field == field_id);
            if !mine {
                issues.push(SchemaIssue::new(
                    format!("/{field_id}"),
                    "that file is not attached to this question",
                ));
                break;
            }
        }
    }

    Ok(issues)
}

/// Multipart failures are the client's, not ours -- except the one that means
/// "you sent more bytes than this deployment accepts", which has its own status
/// so the page can say so plainly.
fn multipart_error(error: axum::extract::multipart::MultipartError) -> AppError {
    if error.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE {
        AppError::TooLarge
    } else {
        AppError::Invalid(vec![SchemaIssue::new("/", "the upload was malformed")])
    }
}

#[cfg(test)]
mod tests {
    use super::valid_thread_id;

    #[test]
    fn thread_ids_are_short_url_safe_tokens() {
        assert!(valid_thread_id("7f3c2a1e-9b4d-4c6e-8f00-1a2b3c4d5e6f"));
        assert!(valid_thread_id("thr_1"));

        assert!(!valid_thread_id(""));
        assert!(!valid_thread_id(&"a".repeat(65)));
        // Nothing that could mean something in a path or a query.
        assert!(!valid_thread_id("../threads"));
        assert!(!valid_thread_id("a b"));
        assert!(!valid_thread_id("a?b=c"));
    }
}
