// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The machine credential tree: what an AI agent presents to `/api/*`.
//!
//! Two kinds, one verifier. Both resolve to the same thing a Clerk session
//! token resolves to -- an org, a subject and a role -- because an agent acts
//! on the team side, not the participant side.
//!
//! | kind | wire format | lifetime | for |
//! |---|---|---|---|
//! | session token | HS256 JWT + `X-API-Key` | 90 minutes | the widget: the agent acts *as* the signed-in member |
//! | API key | `ob_sk_<43 chars>` | until revoked | unattended workflows, with no browser anywhere |
//!
//! ## Why not a Clerk credential
//!
//! Clerk's Backend API can mint a session token, and it was the obvious first
//! answer. It is wrong here for two independent reasons. Such a token carries
//! no `azp`, so `CLERK_AUTHORIZED_PARTIES` rejects it the moment that check is
//! switched on in production -- the check exists precisely to keep non-browser
//! tokens off `/api`, and relaxing it to admit agents would reopen the hole it
//! was added to close. And minting one requires `CLERK_SECRET_KEY`, which would
//! have to sit in the agent sandbox: full Clerk admin authority handed to a
//! process whose job is to read submissions.
//!
//! Clerk's own M2M tokens and organization API keys would avoid the second
//! problem, but every opaque one costs a network round-trip to Clerk on *every*
//! request, and this service otherwise talks to Clerk only to fetch a public
//! JWKS. A credential we mint is one we can verify locally and revoke
//! ourselves.
//!
//! ## Why this module lives in `crate::auth`
//!
//! [`OrgId::from_verified_claim`] is `pub(in crate::auth)`. That is what makes
//! "scope this query by org" a compile error rather than a review convention,
//! and it means any new way of establishing an org has to be written here,
//! next to the others, where it is visible.

use axum::http::HeaderMap;
use chrono::{DateTime, Utc};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

use crate::auth::caller_key;
use crate::auth::extract::{AuthMethod, OrgRole};
use crate::auth::ids::{ClerkUserId, OrgId};
use crate::config::Config;
use crate::error::AppError;
use crate::repo::agent_keys::{self, SECRET_PREFIX};
use crate::state::AppState;

/// Marks a token as ours and as this kind. A token minted for some other
/// purpose with the same secret would fail here rather than being accepted for
/// something it was never meant to authorize.
const TOKEN_KIND: &str = "agent_session";
const ISSUER: &str = "ob-service";

/// The claims of an agent session token.
///
/// Named `tenant` rather than `org` to match the shape Urai's own security
/// guide documents, so somebody reading both sees one vocabulary.
#[derive(Debug, Serialize, Deserialize)]
pub struct AgentClaims {
    pub iss: String,
    pub kind: String,
    /// The Clerk organization id. The whole point of the signature.
    pub tenant: String,
    /// The Clerk user id this token was minted for.
    pub sub: String,
    pub role: String,
    pub exp: i64,
    pub iat: i64,
}

/// What a verified machine credential establishes.
pub struct AgentIdentity {
    pub org: OrgId,
    pub user: ClerkUserId,
    pub role: OrgRole,
    pub method: AuthMethod,
}

/// Mints a short-lived session token for a signed-in member.
///
/// The caller must already hold a *human* `OrgCtx`; see `RequireHuman`. Nothing
/// here reads the request, so there is no path by which a caller names its own
/// tenant or role.
pub fn mint_session_token(
    config: &Config,
    org: &OrgId,
    user: &ClerkUserId,
    role: OrgRole,
) -> anyhow::Result<(String, DateTime<Utc>)> {
    let now = Utc::now();
    let expires_at = now + chrono::Duration::seconds(config.agent_session_ttl_secs);

    let claims = AgentClaims {
        iss: ISSUER.to_string(),
        kind: TOKEN_KIND.to_string(),
        tenant: org.as_str().to_string(),
        sub: user.as_str().to_string(),
        role: role.as_str().to_string(),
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

/// Verifies either kind of machine credential.
///
/// Returns `Ok(None)` when the credential is not one of ours at all, so the
/// caller can go on trying other schemes; `Err` only when it *is* one of ours
/// and is bad. That distinction keeps a malformed Clerk cookie from being
/// reported as a broken agent token and vice versa.
///
/// A session token also needs the caller key in `headers`; see
/// [`crate::auth::caller_key`]. An API key does not -- it is already a secret.
pub async fn verify(
    state: &AppState,
    credential: &str,
    headers: &HeaderMap,
) -> Result<Option<AgentIdentity>, AppError> {
    if let Some(rest) = credential.strip_prefix(SECRET_PREFIX) {
        // Non-empty guard: `ob_sk_` on its own is not a key, and hashing it
        // would be a pointless query.
        if rest.is_empty() {
            return Ok(None);
        }
        return verify_api_key(state, credential).await.map(Some);
    }

    // Not obviously ours. A Clerk JWT reaches here too, so a failed decode is
    // "not mine", not "invalid" -- the caller keeps trying.
    let Ok(identity) = verify_session_token(state, credential) else {
        return Ok(None);
    };
    // Only now, once the token is known to be ours: the key is what makes a
    // token read out of the page useless anywhere but the agent.
    caller_key::require(&state.config, headers)?;
    Ok(Some(identity))
}

fn verify_session_token(state: &AppState, token: &str) -> Result<AgentIdentity, AppError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&[ISSUER]);
    // These tokens carry no audience; the `kind` claim is what pins their
    // purpose, and it is checked below.
    validation.validate_aud = false;
    // A few seconds, not the 30 the Clerk path allows. These are minted by this
    // process against its own clock, so the only skew is between replicas.
    validation.leeway = 5;

    let data = jsonwebtoken::decode::<AgentClaims>(
        token,
        &DecodingKey::from_secret(state.config.agent_token_secret.as_bytes()),
        &validation,
    )
    .map_err(|_| AppError::Unauthorized)?;

    if data.claims.kind != TOKEN_KIND {
        return Err(AppError::Unauthorized);
    }

    let role = OrgRole::parse(&data.claims.role).ok_or(AppError::Forbidden)?;

    Ok(AgentIdentity {
        org: OrgId::from_verified_claim(data.claims.tenant),
        user: ClerkUserId::from_verified_claim(data.claims.sub),
        role,
        method: AuthMethod::AgentSession,
    })
}

async fn verify_api_key(state: &AppState, secret: &str) -> Result<AgentIdentity, AppError> {
    let key = agent_keys::resolve(&state.db, secret)
        .await?
        .ok_or(AppError::Unauthorized)?;

    let role = OrgRole::parse(&key.role).ok_or(AppError::Forbidden)?;

    // Best-effort, and after the decision rather than before it: an audit
    // column must not be able to fail a request.
    agent_keys::touch(&state.db, key.id).await;

    Ok(AgentIdentity {
        // The subject of a key is the person who created it. A key has no
        // session of its own, and attributing its writes to nobody would make
        // `created_by_clerk_user_id` on every row it touches meaningless.
        user: ClerkUserId::from_verified_claim(key.created_by_clerk_user_id),
        org: OrgId::from_verified_claim(key.clerk_org_id),
        role,
        method: AuthMethod::ApiKey,
    })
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

    /// Mirrors `verify_session_token`'s settings exactly, `leeway` included --
    /// `Validation::new` defaults it to 60 seconds, which would quietly accept a
    /// token that expired a moment ago and make the expiry test meaningless.
    fn decode(config: &Config, token: &str) -> jsonwebtoken::errors::Result<AgentClaims> {
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_issuer(&[ISSUER]);
        validation.validate_aud = false;
        validation.leeway = 5;
        jsonwebtoken::decode::<AgentClaims>(
            token,
            &DecodingKey::from_secret(config.agent_token_secret.as_bytes()),
            &validation,
        )
        .map(|d| d.claims)
    }

    #[test]
    fn a_minted_token_round_trips_with_its_tenant_and_role() {
        let config = config("test-secret");
        let (token, expires_at) = mint_session_token(
            &config,
            &OrgId::for_test("org_abc"),
            &ClerkUserId::for_test("user_xyz"),
            OrgRole::Member,
        )
        .unwrap();

        let claims = decode(&config, &token).unwrap();
        assert_eq!(claims.tenant, "org_abc");
        assert_eq!(claims.sub, "user_xyz");
        assert_eq!(claims.role, "member");
        assert_eq!(claims.kind, TOKEN_KIND);
        assert_eq!(claims.exp, expires_at.timestamp());
    }

    #[test]
    fn a_token_signed_with_another_secret_does_not_verify() {
        let (token, _) = mint_session_token(
            &config("the-real-secret"),
            &OrgId::for_test("org_abc"),
            &ClerkUserId::for_test("user_xyz"),
            OrgRole::Admin,
        )
        .unwrap();

        assert!(decode(&config("a-different-secret"), &token).is_err());
    }

    #[test]
    fn a_tampered_payload_does_not_verify() {
        let config = config("test-secret");
        let (token, _) = mint_session_token(
            &config,
            &OrgId::for_test("org_abc"),
            &ClerkUserId::for_test("user_xyz"),
            OrgRole::Member,
        )
        .unwrap();

        // Flip a character in the payload segment. The signature covers it, so
        // this must fail rather than yielding a different tenant.
        let mut parts: Vec<&str> = token.split('.').collect();
        let payload = parts[1].to_string();
        let mutated = format!("{}A{}", &payload[..payload.len() - 1], "");
        parts[1] = &mutated;
        assert!(decode(&config, &parts.join(".")).is_err());
    }

    #[test]
    fn an_expired_token_does_not_verify() {
        // Well past the 5-second leeway the verifier allows.
        let config = Config {
            agent_session_ttl_secs: -600,
            ..config("test-secret")
        };
        let (token, _) = mint_session_token(
            &config,
            &OrgId::for_test("org_abc"),
            &ClerkUserId::for_test("user_xyz"),
            OrgRole::Member,
        )
        .unwrap();

        assert!(decode(&config, &token).is_err());
    }
}
