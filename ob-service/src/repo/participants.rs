// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The participant side of the database.
//!
//! Scoped by a verified session rather than an `OrgId`: a participant has no
//! Clerk identity, and every function here derives the form and org from their
//! own session row rather than trusting anything in the request.

use std::collections::BTreeSet;

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::token::{self, Token};
use crate::domain::answer::{AnswerMap, AnswerRow};
use crate::domain::pipeline::LifecycleStatus;
use crate::domain::schema::FormSchema;
use crate::repo::cards;

/// Everything a participant request needs, resolved from one cookie lookup.
#[derive(Debug, Clone)]
pub struct ParticipantSession {
    pub session_id: Uuid,
    pub invitation_id: Uuid,
    pub submission_id: Uuid,
    pub form_id: Uuid,
    pub form_version_id: Uuid,
    pub clerk_org_id: String,
    pub email: String,
    pub submission_status: String,
    pub form_title: String,
    pub form_status: String,
    pub closes_at: Option<DateTime<Utc>>,
    pub opens_at: Option<DateTime<Utc>>,
    pub allow_edit_after_submit: bool,
    /// What the form serves *now*. Compared with `form_version_id` to decide
    /// whether an unfinished draft can roll forward.
    pub published_version_id: Option<Uuid>,
    /// Section id opening the page they were last on, for a paged form. A hint
    /// the page may ignore -- see `resume_section_id` on the column.
    pub resume_section_id: Option<String>,
    /// Whether this form lets the participant's assistant in. Read with the
    /// session so the assistant's credential is refused the moment a member
    /// turns it off, not when its token next expires.
    pub participant_assistant: bool,
    /// The palette the participant pages are drawn in.
    pub participant_theme: String,
}

pub struct Landing {
    pub email: String,
    pub form_title: String,
    pub already_submitted: bool,
    pub accepting: bool,
    pub participant_theme: String,
}

/// Reads what the landing page shows before exchange, without mutating.
///
/// A bare GET on a magic link must not change anything: corporate scanners
/// prefetch URLs in email, so opening the link is only ever a read. The POST
/// that follows is what creates the session.
pub async fn landing(db: &PgPool, secret: &str) -> sqlx::Result<Option<Landing>> {
    let hash = token::hash(secret);

    let row = sqlx::query!(
        r#"SELECT i.email, i.status AS invitation_status,
                  f.title, f.status AS form_status, f.opens_at, f.closes_at,
                  f.participant_theme,
                  s.status AS "submission_status?"
           FROM invitations i
           JOIN forms f ON f.id = i.form_id
           LEFT JOIN submissions s ON s.invitation_id = i.id
           WHERE i.token_hash = $1 AND i.status <> 'revoked'"#,
        hash
    )
    .fetch_optional(db)
    .await?;

    Ok(row.map(|r| Landing {
        email: r.email,
        form_title: r.title,
        already_submitted: r.submission_status.as_deref() == Some("submitted"),
        accepting: accepting(&r.form_status, r.opens_at, r.closes_at),
        participant_theme: r.participant_theme,
    }))
}

/// `forms.closes_at` and `status` are the only authority on whether writes are
/// allowed. Invitation and session expiry govern the credential, never the
/// window -- three independent clocks is how "the link expired but the form is
/// open" tickets happen.
pub fn accepting(
    form_status: &str,
    opens_at: Option<DateTime<Utc>>,
    closes_at: Option<DateTime<Utc>>,
) -> bool {
    let now = Utc::now();
    form_status == "published"
        && opens_at.is_none_or(|o| o <= now)
        && closes_at.is_none_or(|c| c > now)
}

/// Exchanges a valid invitation token for a session, creating the submission if
/// this is the first visit.
///
/// The submission row is created here rather than at first save so everything
/// afterwards hangs off a stable id, which removes a whole class of races
/// between autosave and (later) attachment upload.
pub async fn exchange(
    db: &PgPool,
    secret: &str,
    expires_at: DateTime<Utc>,
    ip: Option<std::net::IpAddr>,
    user_agent: Option<&str>,
) -> sqlx::Result<Option<String>> {
    let hash = token::hash(secret);
    let mut tx = db.begin().await?;

    let invitation = sqlx::query!(
        r#"SELECT i.id, i.form_id, i.clerk_org_id, f.published_version_id
           FROM invitations i
           JOIN forms f ON f.id = i.form_id
           WHERE i.token_hash = $1 AND i.status <> 'revoked'"#,
        hash
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(invitation) = invitation else {
        return Ok(None);
    };
    // A form with nothing published has no version to pin.
    let Some(version_id) = invitation.published_version_id else {
        return Ok(None);
    };

    sqlx::query!(
        r#"UPDATE invitations
           SET status = CASE WHEN status = 'pending' THEN 'opened' ELSE status END,
               opened_at = coalesce(opened_at, now())
           WHERE id = $1"#,
        invitation.id
    )
    .execute(&mut *tx)
    .await?;

    sqlx::query!(
        r#"INSERT INTO submissions
             (form_id, form_version_id, clerk_org_id, invitation_id, first_opened_at)
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (invitation_id) DO UPDATE
             SET first_opened_at = coalesce(submissions.first_opened_at, now())"#,
        invitation.form_id,
        version_id,
        invitation.clerk_org_id,
        invitation.id
    )
    .execute(&mut *tx)
    .await?;

    // They now hold a session and a draft, which is the `in_progress` the board
    // shows. Placed before the session insert only so it shares the early
    // returns above -- a token that resolves to nothing must not move a card.
    cards::sync_lifecycle(&mut tx, invitation.id, LifecycleStatus::InProgress).await?;

    let Token {
        secret: cookie,
        hash: cookie_hash,
    } = token::mint();
    sqlx::query!(
        r#"INSERT INTO participant_sessions
             (invitation_id, cookie_token_hash, expires_at, ip, user_agent)
           VALUES ($1, $2, $3, $4, $5)"#,
        invitation.id,
        cookie_hash,
        expires_at,
        ip.map(sqlx::types::ipnetwork::IpNetwork::from),
        user_agent
    )
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Some(cookie))
}

/// Resolves a session cookie. Returns `None` for revoked, expired or unknown
/// cookies alike -- the caller cannot tell which.
pub async fn resolve_session(
    db: &PgPool,
    cookie: &str,
) -> sqlx::Result<Option<ParticipantSession>> {
    let hash = token::hash(cookie);

    sqlx::query_as!(
        ParticipantSession,
        r#"SELECT ps.id AS session_id, ps.invitation_id,
                  s.id AS submission_id, s.form_id, s.form_version_id,
                  s.clerk_org_id, s.status AS submission_status,
                  i.email,
                  f.title AS form_title, f.status AS form_status,
                  f.closes_at, f.opens_at, f.allow_edit_after_submit,
                  f.published_version_id,
                  s.resume_section_id,
                  f.participant_assistant, f.participant_theme
           FROM participant_sessions ps
           JOIN invitations i ON i.id = ps.invitation_id
           JOIN submissions  s ON s.invitation_id = i.id
           JOIN forms        f ON f.id = s.form_id
           WHERE ps.cookie_token_hash = $1
             AND ps.revoked_at IS NULL
             AND ps.expires_at > now()
             AND i.status <> 'revoked'"#,
        hash
    )
    .fetch_optional(db)
    .await
}

/// The same session, named by its row id rather than by the secret in a cookie.
///
/// For the assistant's token, which carries an id. Every condition below is the
/// one `resolve_session` applies -- not revoked, not expired, invitation still
/// live -- so a session that has stopped working for the participant has
/// stopped working for their assistant in the same instant. Duplicated rather
/// than shared because the WHERE clause is the security boundary: two callers
/// reading one query is how a condition gets relaxed for one of them by
/// accident.
pub async fn resolve_session_by_id(
    db: &PgPool,
    session_id: Uuid,
) -> sqlx::Result<Option<ParticipantSession>> {
    sqlx::query_as!(
        ParticipantSession,
        r#"SELECT ps.id AS session_id, ps.invitation_id,
                  s.id AS submission_id, s.form_id, s.form_version_id,
                  s.clerk_org_id, s.status AS submission_status,
                  i.email,
                  f.title AS form_title, f.status AS form_status,
                  f.closes_at, f.opens_at, f.allow_edit_after_submit,
                  f.published_version_id,
                  s.resume_section_id,
                  f.participant_assistant, f.participant_theme
           FROM participant_sessions ps
           JOIN invitations i ON i.id = ps.invitation_id
           JOIN submissions  s ON s.invitation_id = i.id
           JOIN forms        f ON f.id = s.form_id
           WHERE ps.id = $1
             AND ps.revoked_at IS NULL
             AND ps.expires_at > now()
             AND i.status <> 'revoked'"#,
        session_id
    )
    .fetch_optional(db)
    .await
}

/// Extends a session when less than half its window remains, so an active
/// participant is never logged out mid-form.
pub async fn touch_session(db: &PgPool, session_id: Uuid, window_days: i64) -> sqlx::Result<()> {
    sqlx::query!(
        r#"UPDATE participant_sessions
           SET last_seen_at = now(),
               expires_at = CASE
                 WHEN expires_at < now() + ($2 || ' days')::interval / 2
                 THEN now() + ($2 || ' days')::interval
                 ELSE expires_at
               END
           WHERE id = $1"#,
        session_id,
        window_days.to_string()
    )
    .execute(db)
    .await?;
    Ok(())
}

/// Moves an unfinished draft onto a newer published version.
///
/// The caller has already established that nothing is lost by moving (see
/// `domain::rollover`); what this adds is that a version can only ever move
/// *forward*, and only while the submission is still in progress. Both live in
/// the statement rather than in the handler, so a second caller cannot get it
/// wrong and a concurrent submit cannot be overtaken.
///
/// `hidden_fields` is deliberately left alone: it is rewritten from the new
/// version by the next save or submit, and it describes the answers as they
/// stand either way.
pub async fn repin(db: &PgPool, submission_id: Uuid, next: Uuid) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        r#"UPDATE submissions s
           SET form_version_id = $2
           FROM form_versions old, form_versions new
           WHERE s.id = $1
             AND s.status = 'in_progress'
             AND old.id = s.form_version_id
             AND new.id = $2
             AND new.form_id = s.form_id
             AND new.published_at IS NOT NULL
             AND new.version > old.version"#,
        submission_id,
        next
    )
    .execute(db)
    .await?;

    Ok(result.rows_affected() == 1)
}

pub async fn schema_for(db: &PgPool, form_version_id: Uuid) -> sqlx::Result<FormSchema> {
    let raw = sqlx::query_scalar!(
        "SELECT schema FROM form_versions WHERE id = $1",
        form_version_id
    )
    .fetch_one(db)
    .await?;

    serde_json::from_value(raw).map_err(|e| sqlx::Error::Decode(Box::new(e)))
}

/// The form's description, read where the form page is served rather than
/// carried on `ParticipantSession`: the session is resolved on every
/// participant request, autosaves included, and only this one page shows it.
pub async fn form_description(db: &PgPool, form_id: Uuid) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar!("SELECT description FROM forms WHERE id = $1", form_id)
        .fetch_one(db)
        .await
}

pub async fn load_answers(db: &PgPool, submission_id: Uuid) -> sqlx::Result<AnswerMap> {
    let raw = sqlx::query_scalar!(
        "SELECT answers FROM submissions WHERE id = $1",
        submission_id
    )
    .fetch_one(db)
    .await?;

    serde_json::from_value(raw).map_err(|e| sqlx::Error::Decode(Box::new(e)))
}

/// `hidden` is written in the same statement as `answers`, never separately:
/// the two describe the same moment, and a writer that updated one without the
/// other would leave the analytics counting questions nobody was asked.
pub async fn save_answers(
    db: &PgPool,
    submission_id: Uuid,
    answers: &AnswerMap,
    hidden: &BTreeSet<String>,
    resume_section_id: Option<&str>,
) -> sqlx::Result<()> {
    let document = serde_json::to_value(answers).expect("answers always serialize");
    let hidden: Vec<String> = hidden.iter().cloned().collect();

    // `COALESCE` rather than an overwrite: an autosave from a client that does
    // not page -- the single-page form, an older tab -- must not erase where a
    // paged one had got to.
    sqlx::query!(
        r#"UPDATE submissions
           SET answers = $2, hidden_fields = $3, last_saved_at = now(),
               resume_section_id = COALESCE($4, resume_section_id)
           WHERE id = $1 AND status = 'in_progress'"#,
        submission_id,
        document,
        &hidden,
        resume_section_id
    )
    .execute(db)
    .await?;
    Ok(())
}

/// Submits, exploding the answers into `submission_answers` in the same
/// transaction so the normalized view can never disagree with the jsonb.
pub async fn submit(
    db: &PgPool,
    session: &ParticipantSession,
    answers: &AnswerMap,
    rows: &[AnswerRow],
    hidden: &BTreeSet<String>,
) -> sqlx::Result<()> {
    let document = serde_json::to_value(answers).expect("answers always serialize");
    let hidden: Vec<String> = hidden.iter().cloned().collect();
    let mut tx = db.begin().await?;

    sqlx::query!(
        r#"UPDATE submissions
           SET answers = $2, hidden_fields = $3, status = 'submitted',
               submitted_at = now(), last_saved_at = now()
           WHERE id = $1"#,
        session.submission_id,
        document,
        &hidden
    )
    .execute(&mut *tx)
    .await?;

    // Re-submitting (allowed only when the form permits it) replaces the
    // previous explode rather than accumulating duplicates.
    sqlx::query!(
        "DELETE FROM submission_answers WHERE submission_id = $1",
        session.submission_id
    )
    .execute(&mut *tx)
    .await?;

    for row in rows {
        sqlx::query!(
            r#"INSERT INTO submission_answers
                 (submission_id, form_id, form_version_id, clerk_org_id,
                  field_id, field_type, ordinal,
                  value_text, value_num, value_bool, value_date, value_attachment_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)"#,
            session.submission_id,
            session.form_id,
            session.form_version_id,
            session.clerk_org_id,
            row.field_id,
            row.field_type,
            row.ordinal,
            row.value_text,
            row.value_num
                .map(|n| sqlx::types::BigDecimal::try_from(n).unwrap_or_default()),
            row.value_bool,
            row.value_date,
            row.value_attachment_id,
        )
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query!(
        "UPDATE invitations SET status = 'submitted' WHERE id = $1",
        session.invitation_id
    )
    .execute(&mut *tx)
    .await?;

    // Idempotent by construction, which matters because `allow_edit_after_submit`
    // lets this whole function run again: the card is already in the submitted
    // column, so the second pass writes no transition.
    cards::sync_lifecycle(&mut tx, session.invitation_id, LifecycleStatus::Submitted).await?;

    tx.commit().await?;
    Ok(())
}

/// Ends a participant session. Revoked server-side rather than only clearing the
/// cookie, so signing out on a shared machine actually invalidates the
/// credential.
pub async fn end_session(db: &PgPool, session_id: Uuid) -> sqlx::Result<()> {
    sqlx::query!(
        "UPDATE participant_sessions SET revoked_at = now() WHERE id = $1",
        session_id
    )
    .execute(db)
    .await?;
    Ok(())
}

/// How many assistant conversations one submission may record. Far past what a
/// person starts while filling in one form; it is here because the thread id
/// comes from the browser, and a loop posting fresh ids should fill a bounded
/// list rather than a table.
pub const MAX_THREADS_PER_SUBMISSION: i64 = 50;

/// Remembers that this submission's participant has an assistant conversation
/// with this thread id. Idempotent, so the page can report a thread every time
/// it opens one rather than only when it is created.
///
/// Returns whether the id is now recorded -- false only when the submission is
/// already at [`MAX_THREADS_PER_SUBMISSION`].
pub async fn record_thread(
    db: &PgPool,
    session: &ParticipantSession,
    thread_id: &str,
) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        r#"INSERT INTO submission_threads (submission_id, clerk_org_id, thread_id)
           SELECT $1, $2, $3
           WHERE (SELECT count(*) FROM submission_threads WHERE submission_id = $1) < $4
           ON CONFLICT (submission_id, thread_id) DO NOTHING"#,
        session.submission_id,
        session.clerk_org_id,
        thread_id,
        MAX_THREADS_PER_SUBMISSION,
    )
    .execute(db)
    .await?;

    if result.rows_affected() == 1 {
        return Ok(true);
    }
    // Nothing inserted: either it was already there, which is success, or the
    // cap refused it.
    let known = sqlx::query_scalar!(
        r#"SELECT EXISTS (
               SELECT 1 FROM submission_threads WHERE submission_id = $1 AND thread_id = $2
           ) AS "known!""#,
        session.submission_id,
        thread_id,
    )
    .fetch_one(db)
    .await?;
    Ok(known)
}
