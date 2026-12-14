// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The participant credential.
//!
//! Deliberately a separate extractor from [`OrgCtx`](super::extract::OrgCtx),
//! reachable only under `/api/p/*`. One extractor that accepted either a Clerk
//! token or a participant cookie would be the escalation path from participant
//! to org admin, so they never meet.
//!
//! Two credentials produce one of these, and both name the same participant
//! session: the cookie a browser holds, and the short-lived token that browser
//! hands to its assistant. [`ParticipantMethod`] records which, and
//! [`RequireHumanParticipant`] is what the routes that a machine may never
//! reach ask for. Neither credential is accepted anywhere above `/api/p`.

use axum::extract::FromRequestParts;
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::request::Parts;

use crate::auth::{caller_key, participant_agent};
use crate::error::AppError;
use crate::repo::participants::{self, ParticipantSession};
use crate::state::AppState;

/// Path=/ so the cookie is sent on document requests too, not just `/api`.
/// `__Host-` in production (which requires Secure and Path=/) but not on
/// http://localhost, where the prefix would make the cookie unsettable.
pub const COOKIE_NAME: &str = "ob_participant";

pub fn cookie_header(value: &str, max_age_days: i64, secure: bool) -> String {
    let mut cookie = format!(
        "{COOKIE_NAME}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={}",
        max_age_days * 24 * 60 * 60
    );
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

pub fn clearing_cookie(secure: bool) -> String {
    let mut cookie = format!("{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

/// How a participant proved who they are.
///
/// Recorded on every [`ParticipantCtx`] for the same reason `AuthMethod` is
/// recorded on an `OrgCtx`: "did they write that, or did their assistant" is
/// the first question anyone asks of a submitted answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticipantMethod {
    /// The session cookie, from a browser the participant is sitting at.
    Cookie,
    /// A short-lived token minted for that browser and now presented by the
    /// assistant acting on their behalf.
    AgentSession,
}

impl ParticipantMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cookie => "cookie",
            Self::AgentSession => "agent_session",
        }
    }

    pub fn is_machine(self) -> bool {
        matches!(self, Self::AgentSession)
    }
}

/// A participant proven by their own credential. Carries the form and org
/// resolved from their session row, never from anything in the request.
#[derive(Debug, Clone)]
pub struct ParticipantCtx {
    pub session: ParticipantSession,
    pub method: ParticipantMethod,
}

impl FromRequestParts<AppState> for ParticipantCtx {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // The cookie first: it is the common case, and it is the only one that
        // costs nothing but the lookup every request makes anyway.
        let (session, method) = match read_cookie(parts) {
            Some(cookie) => (
                participants::resolve_session(&state.db, &cookie).await?,
                ParticipantMethod::Cookie,
            ),
            None => {
                // An agent has no cookie jar, so its token arrives as a bearer.
                // The claim names a session *id*; the row is what decides
                // whether that session is still alive, which is why it is read
                // here rather than trusted from the token.
                let token = bearer_token(parts).ok_or(AppError::Unauthorized)?;
                let session_id = participant_agent::verify(&state.config, &token)?
                    .ok_or(AppError::Unauthorized)?;
                // Same second factor as the team side: this token sits in the
                // participant's page too.
                caller_key::require(&state.config, &parts.headers)?;

                (
                    participants::resolve_session_by_id(&state.db, session_id).await?,
                    ParticipantMethod::AgentSession,
                )
            }
        };

        let session = session.ok_or(AppError::Unauthorized)?;

        // A form whose team turned the assistant off refuses its credential
        // here, on every route at once, rather than trusting each handler to
        // ask. The session itself is fine -- the participant's cookie still works.
        if method.is_machine() && !session.participant_assistant {
            tracing::warn!(
                form = %session.form_id,
                "assistant credential refused: the form has its assistant turned off"
            );
            return Err(AppError::Forbidden);
        }

        // Rolling expiry: coming back inside the window extends it, which is
        // what makes "close the browser and return later" work. The assistant
        // extends it too -- it is the participant's own session, being used.
        participants::touch_session(
            &state.db,
            session.session_id,
            state.config.participant_session_days,
        )
        .await?;

        Ok(Self { session, method })
    }
}

/// Authorization on top of [`ParticipantCtx`], for routes a machine may never
/// reach: submitting, signing out, and everything to do with files.
///
/// Submitting is the line. The assistant may fill a draft in -- that is what it
/// is for, and every word of it is on screen to be read and changed before it
/// counts -- but the act that turns a draft into an answer under somebody's
/// name is theirs. Signing out is the same act in reverse, and files come off
/// a person's own disk, so neither has any business on a machine credential.
///
/// The mirror of [`RequireHuman`](super::extract::RequireHuman), and for the
/// same reason: it asks how the caller proved who they are, not who they are.
#[derive(Debug, Clone)]
pub struct RequireHumanParticipant(pub ParticipantCtx);

impl FromRequestParts<AppState> for RequireHumanParticipant {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let ctx = ParticipantCtx::from_request_parts(parts, state).await?;
        if ctx.method.is_machine() {
            tracing::warn!(
                method = ctx.method.as_str(),
                "machine credential refused on a human-only participant route"
            );
            return Err(AppError::Forbidden);
        }
        Ok(Self(ctx))
    }
}

fn bearer_token(parts: &Parts) -> Option<String> {
    parts
        .headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
}

fn read_cookie(parts: &Parts) -> Option<String> {
    parts
        .headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|header| header.split(';'))
        .filter_map(|pair| pair.split_once('='))
        .find(|(name, _)| name.trim() == COOKIE_NAME)
        .map(|(_, value)| value.trim().to_string())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_is_host_only_and_path_root() {
        let c = cookie_header("abc", 30, true);
        // Path=/ matters: with Path=/api the browser would not send it on the
        // document request, and SSR of the participant page would silently
        // degrade.
        assert!(c.contains("Path=/;"), "{c}");
        assert!(c.contains("HttpOnly"));
        assert!(c.contains("SameSite=Lax"));
        assert!(c.contains("Secure"));
        assert!(c.contains("Max-Age=2592000"));
    }

    #[test]
    fn insecure_origin_omits_secure() {
        assert!(!cookie_header("abc", 1, false).contains("Secure"));
    }
}
