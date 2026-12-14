// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The machine credential a participant's assistant presents.
//!
//! Deliberately its own module rather than an arm of [`crate::auth::agent`].
//! That one mints credentials that name an org and a role, and every one of
//! them resolves to an `OrgCtx`. This one names *one participant session* and
//! resolves to a [`ParticipantCtx`](super::participant::ParticipantCtx), which
//! is the only thing `/api/p/*` accepts. Keeping them apart in the source is
//! what keeps them apart in the type system: there is no way to write a handler
//! that takes either, because there is no type that both produce.
//!
//! ## What the token says, and what it does not
//!
//! It carries a *session id*, not a session. The row is re-read on every
//! request, so a revoked invitation, an expired session or a signed-out browser
//! kills the assistant's access at the same instant it kills the participant's
//! own -- which would not be true of a token that carried the submission id and
//! trusted it. The claims decide nothing except which row to read.
//!
//! It is signed with `AGENT_TOKEN_SECRET`, the same key as the team-side token,
//! and told apart by its `kind`. Two secrets would mean two rotation stories
//! for one blast radius; the `kind` check is what stops a team token being
//! replayed here (and vice versa), and it is checked before anything else in
//! the payload is believed.
//!
//! ## Why the chat id is derived rather than the submission id
//!
//! The widget keys a person's conversations by `userId`, so whoever knows that
//! value can read those conversations. A submission id would do the job and is
//! unguessable, but it is *printed in team-side URLs* -- so it is known to
//! people other than the participant. An HMAC of it under a secret nobody else
//! holds is the same identifier with none of that history.

use base64::Engine as _;
use chrono::{DateTime, Utc};
use hmac::{Hmac, KeyInit, Mac};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

use crate::config::Config;
use crate::error::AppError;

/// Marks a token as ours and as *this* kind. A team-side agent token signed
/// with the same secret fails here rather than being accepted for something it
/// was never meant to authorize.
const TOKEN_KIND: &str = "participant_session";
const ISSUER: &str = "ob-service";

#[derive(Debug, Serialize, Deserialize)]
pub struct ParticipantAgentClaims {
    pub iss: String,
    pub kind: String,
    /// `participant_sessions.id`. The row it names is re-read on every request;
    /// this claim only decides *which* row, never what it says.
    pub sid: Uuid,
    pub exp: i64,
    pub iat: i64,
}

/// Mints a short-lived token for a participant who is holding their own cookie.
///
/// Nothing here reads the request. The caller must already hold a cookie-proven
/// session, so there is no path by which a caller names the session it wants.
pub fn mint_session_token(
    config: &Config,
    session_id: Uuid,
) -> anyhow::Result<(String, DateTime<Utc>)> {
    let now = Utc::now();
    let expires_at = now + chrono::Duration::seconds(config.agent_session_ttl_secs);

    let claims = ParticipantAgentClaims {
        iss: ISSUER.to_string(),
        kind: TOKEN_KIND.to_string(),
        sid: session_id,
        exp: expires_at.timestamp(),
        iat: now.timestamp(),
    };

    let token = jsonwebtoken::encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(config.agent_token_secret.as_bytes()),
    )?;

    Ok((token, expires_at))
}

/// Verifies a participant agent token and returns the session it names.
///
/// `Ok(None)` means "not one of ours at all", so the caller can go on trying
/// other schemes; the caller then reads the row, which is what actually decides
/// whether the session is still alive.
pub fn verify(config: &Config, token: &str) -> Result<Option<Uuid>, AppError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&[ISSUER]);
    validation.validate_aud = false;
    // A few seconds: these are minted by this process against its own clock, so
    // the only skew is between replicas.
    validation.leeway = 5;

    let Ok(data) = jsonwebtoken::decode::<ParticipantAgentClaims>(
        token,
        &DecodingKey::from_secret(config.agent_token_secret.as_bytes()),
        &validation,
    ) else {
        return Ok(None);
    };

    // Checked before the payload is believed: this is what stops a team-side
    // agent token, signed with the same secret, from naming a session here.
    if data.claims.kind != TOKEN_KIND {
        return Ok(None);
    }

    Ok(Some(data.claims.sid))
}

/// The opaque id the chat widget files this person's conversations under.
///
/// Stable for the life of the submission -- so closing the browser and coming
/// back finds the same conversation, which is the whole promise of the
/// participant session -- and derived under the signing secret, so it cannot be
/// computed by anyone who merely knows a submission id.
pub fn chat_user_id(config: &Config, submission_id: Uuid) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(config.agent_token_secret.as_bytes())
        .expect("HMAC accepts a key of any length");
    mac.update(b"participant-chat:");
    mac.update(submission_id.as_bytes());

    // Half the digest: 128 bits is far past guessing, and a shorter id keeps
    // the widget's own storage keys readable.
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&mac.finalize().into_bytes()[..16])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(secret: &str) -> Config {
        Config {
            agent_token_secret: secret.to_string(),
            agent_session_ttl_secs: 600,
            ..Config::for_test()
        }
    }

    #[test]
    fn a_minted_token_round_trips_with_its_session() {
        let config = config("test-secret");
        let session = Uuid::new_v4();
        let (token, _) = mint_session_token(&config, session).unwrap();

        assert_eq!(verify(&config, &token).unwrap(), Some(session));
    }

    #[test]
    fn a_token_signed_with_another_secret_is_not_ours() {
        let (token, _) = mint_session_token(&config("the-real-secret"), Uuid::new_v4()).unwrap();

        assert_eq!(verify(&config("a-different-secret"), &token).unwrap(), None);
    }

    #[test]
    fn an_expired_token_is_not_ours() {
        let config = Config {
            agent_session_ttl_secs: -600,
            ..config("test-secret")
        };
        let (token, _) = mint_session_token(&config, Uuid::new_v4()).unwrap();

        assert_eq!(verify(&config, &token).unwrap(), None);
    }

    /// The whole point of the `kind` claim: one secret signs both tokens, so
    /// this is the check that keeps the two credential trees apart.
    #[test]
    fn a_team_agent_token_does_not_verify_as_a_participant_one() {
        use crate::auth::extract::OrgRole;
        use crate::auth::ids::{ClerkUserId, OrgId};

        let config = config("shared-secret");
        let (team_token, _) = crate::auth::agent::mint_session_token(
            &config,
            &OrgId::for_test("org_abc"),
            &ClerkUserId::for_test("user_xyz"),
            OrgRole::Admin,
        )
        .unwrap();

        assert_eq!(verify(&config, &team_token).unwrap(), None);
    }

    #[test]
    fn chat_ids_are_stable_per_submission_and_differ_across_secrets() {
        let submission = Uuid::new_v4();
        let a = chat_user_id(&config("secret-one"), submission);

        assert_eq!(a, chat_user_id(&config("secret-one"), submission));
        assert_ne!(a, chat_user_id(&config("secret-two"), submission));
        assert_ne!(a, chat_user_id(&config("secret-one"), Uuid::new_v4()));
        // 16 bytes base64url, no padding.
        assert_eq!(a.len(), 22);
    }
}
