// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::extract::FromRequestParts;
use axum::http::header::{AUTHORIZATION, COOKIE};
use axum::http::request::Parts;

use crate::auth::ids::{ClerkUserId, OrgId};
use crate::error::AppError;
use crate::state::AppState;

/// Clerk's session cookie. clerk-js writes both this and a suffixed
/// `__session_<hash>` variant, so that several apps can share `localhost`
/// without trampling each other.
const SESSION_COOKIE: &str = "__session";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OrgRole {
    Admin,
    Member,
}

impl OrgRole {
    /// Clerk v2 tokens carry the role in `o.rol` *without* the `org:` prefix,
    /// but we tolerate the prefixed v1 form so a token-version rollover cannot
    /// lock everybody out.
    ///
    /// Also parses the role stored on an agent credential, which is why this is
    /// visible to `crate::auth::agent`. An unrecognised role is `None` and the
    /// caller rejects: least privilege, never a default that happens to work.
    pub(in crate::auth) fn parse(raw: &str) -> Option<Self> {
        match raw.trim_start_matches("org:") {
            "admin" => Some(Self::Admin),
            "member" => Some(Self::Member),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }
}

/// How the caller proved who they are.
///
/// Recorded on every `OrgCtx` and logged with every request, because "which of
/// these changes were made by the agent" is the first question an audit asks.
/// It is also what `Capability::AgentCredentialManage` reads -- see
/// [`crate::auth::capabilities`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthMethod {
    /// A Clerk session token, from the browser or from our own server.
    Human,
    /// A short-lived token this service minted for a signed-in member, now
    /// being presented by an agent acting on their behalf.
    AgentSession,
    /// A long-lived `ob_sk_` key. No human is necessarily present.
    ApiKey,
}

impl AuthMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Human => "human",
            Self::AgentSession => "agent_session",
            Self::ApiKey => "api_key",
        }
    }

    /// True for anything a person is not directly driving.
    pub fn is_machine(self) -> bool {
        !matches!(self, Self::Human)
    }
}

/// Proof that the caller is a signed-in Clerk user acting inside a specific
/// organization. Constructing one requires a verified token, so a handler that
/// does *not* take an `OrgCtx` is unauthenticated by construction -- which makes
/// auditing the surface a grep over handler signatures.
///
/// This proves *which org*; it deliberately says nothing about what the caller
/// may do. Authorization is [`crate::auth::capabilities`], and a handler
/// declares what it needs by taking `Allow<caps::Something>` instead of this.
///
/// Three credentials can produce one: a Clerk session token, an agent session
/// token, and an `ob_sk_` API key. All three are *team* credentials naming an
/// org and a role, which is why they share this type -- a handler asking "which
/// org, which role" gets the same answer whoever is calling. `method` records
/// which one it was. Participant credentials still cannot produce one; see
/// `crate::auth::participant`.
#[derive(Debug, Clone)]
pub struct OrgCtx {
    pub org: OrgId,
    pub user: ClerkUserId,
    pub role: OrgRole,
    pub method: AuthMethod,
}

impl FromRequestParts<AppState> for OrgCtx {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // Both credentials are Clerk session JWTs proving the same thing; only
        // the transport differs, and this is the split Clerk itself documents:
        //
        //   * `__session` cookie  -- the browser, same-origin, sent automatically
        //   * `Authorization`     -- our React Router server, which has no cookie
        //                            jar and mints a fresh token via `getToken()`
        //
        // Participant credentials are NOT accepted here. They live on their own
        // extractor under `/api/p/*`; one extractor taking both would be the
        // escalation path from participant to org admin.
        Self::authenticate(parts, state).await
    }
}

impl OrgCtx {
    async fn authenticate(parts: &Parts, state: &AppState) -> Result<Self, AppError> {
        let mut candidates = session_cookies(parts);
        candidates.extend(bearer_token(parts));

        if candidates.is_empty() {
            return Err(AppError::Unauthorized);
        }

        // Rather than reimplementing Clerk's cookie-suffix hash to pick the
        // right `__session_*`, we try each candidate and accept the first that
        // verifies. A cookie belonging to a different Clerk app on the same host
        // fails the issuer check and is skipped.
        //
        // Clerk is tried first, and every candidate is tried against it before
        // any is tried as a machine credential. That ordering is deliberate: a
        // browser request is the common case, and a Clerk token must never take
        // the slower path that touches the database.
        for token in &candidates {
            if let Ok(claims) = state.clerk.verify(token).await {
                // A token with no `o` claim means no active organization. That
                // is a different problem from a bad token, and the frontend
                // handles it differently, so it gets its own error.
                let org = claims.o.ok_or(AppError::NoActiveOrg)?;
                let role = OrgRole::parse(&org.rol).ok_or(AppError::Forbidden)?;

                return Ok(Self {
                    org: OrgId::from_verified_claim(org.id),
                    user: ClerkUserId::from_verified_claim(claims.sub),
                    role,
                    method: AuthMethod::Human,
                });
            }
        }

        // Machine credentials only ever arrive as a bearer token -- an agent has
        // no cookie jar -- but the loop reuses the same candidate list so there
        // is one place where credentials enter.
        for token in &candidates {
            if let Some(identity) = crate::auth::agent::verify(state, token, &parts.headers).await?
            {
                return Ok(Self {
                    org: identity.org,
                    user: identity.user,
                    role: identity.role,
                    method: identity.method,
                });
            }
        }

        Err(AppError::Unauthorized)
    }
}

/// Every `__session` / `__session_<suffix>` value on the request.
fn session_cookies(parts: &Parts) -> Vec<String> {
    parts
        .headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|header| header.split(';'))
        .filter_map(|pair| pair.split_once('='))
        .filter(|(name, _)| {
            let name = name.trim();
            name == SESSION_COOKIE
                || name
                    .strip_prefix(SESSION_COOKIE)
                    .is_some_and(|rest| rest.starts_with('_'))
        })
        .map(|(_, value)| value.trim().to_string())
        .filter(|v| !v.is_empty())
        .collect()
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

// `RequireHuman` and `RequireAdmin` used to live here. Both are now rows in
// `crate::auth::capabilities`: a handler that may not be reached by a machine
// takes `Allow<caps::AgentCredentialManage>`, and one that needs an admin takes
// `Allow<caps::OrgManage>`. Two places expressing one policy is how policies
// drift, and these two had one caller between them.
//
// The reasoning behind the first is unchanged and worth keeping where somebody
// reading the extractors will find it. If an agent token could be presented to
// the endpoint that mints agent tokens, a ten-minute credential would renew
// itself forever, and revoking an API key would not revoke the keys it had
// already issued. Managing credentials is a human act.
//
// The participant tree keeps its own `RequireHumanParticipant`, because
// `ParticipantCtx` is a different type with a different set of things a machine
// may not do -- submitting, signing out, and the file routes.

#[cfg(test)]
mod tests {
    use super::session_cookies;
    use axum::http::Request;

    fn parts(cookie: &str) -> axum::http::request::Parts {
        Request::builder()
            .header("cookie", cookie)
            .body(())
            .unwrap()
            .into_parts()
            .0
    }

    #[test]
    fn picks_up_plain_and_suffixed_session_cookies() {
        let p = parts("__client_uat=123; __session=aaa; __session_9f2b1c=bbb; other=zzz");
        assert_eq!(session_cookies(&p), vec!["aaa", "bbb"]);
    }

    #[test]
    fn ignores_cookies_that_merely_start_with_session() {
        let p = parts("__sessionish=nope; __session=yes");
        assert_eq!(session_cookies(&p), vec!["yes"]);
    }

    #[test]
    fn no_session_cookie_yields_nothing() {
        let p = parts("__client_uat=123");
        assert!(session_cookies(&p).is_empty());
    }
}
