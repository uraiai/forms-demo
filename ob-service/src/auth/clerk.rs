// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use std::collections::HashMap;
use std::time::{Duration, Instant};

use anyhow::Context as _;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde::Deserialize;
use tokio::sync::RwLock;

use crate::config::Config;
use crate::error::AppError;

/// How long a successfully fetched key set is trusted before a proactive refetch.
const JWKS_TTL: Duration = Duration::from_secs(60 * 60);
/// Floor between refetches triggered by an unknown `kid`. Without this, a caller
/// can spray random `kid`s and turn our verifier into a load generator aimed at
/// Clerk.
const MIN_REFETCH_INTERVAL: Duration = Duration::from_secs(60);

/// Claims we rely on from a Clerk **v2** session token.
///
/// Tenancy lives in `o`, so a verified token alone answers "which org, which
/// role" with no call back to Clerk.
#[derive(Debug, Clone, Deserialize)]
pub struct ClerkClaims {
    /// Clerk user id.
    pub sub: String,
    /// Session id. Captured for audit events (slice 5).
    #[serde(default)]
    #[allow(dead_code)]
    pub sid: Option<String>,
    /// Authorized party -- the origin the token was minted for.
    #[serde(default)]
    pub azp: Option<String>,
    /// Active organization. Absent when the user has no org selected.
    #[serde(default)]
    pub o: Option<OrgClaim>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OrgClaim {
    pub id: String,
    /// Role *without* the `org:` prefix -- the `o` object already scopes it.
    pub rol: String,
    /// Clerk permissions and org slug. Deserialized so the claim shape is
    /// documented and validated; consumed from slice 1 onwards.
    #[serde(default)]
    #[allow(dead_code)]
    pub per: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub slg: Option<String>,
}

struct CachedKeys {
    keys: HashMap<String, DecodingKey>,
    fetched_at: Instant,
    last_refetch_attempt: Instant,
}

pub struct ClerkVerifier {
    jwks_url: String,
    authorized_parties: Vec<String>,
    validation: Validation,
    http: reqwest::Client,
    cache: RwLock<Option<CachedKeys>>,
}

impl ClerkVerifier {
    pub fn new(config: &Config) -> Self {
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(std::slice::from_ref(&config.clerk_issuer));
        // Clerk session tokens carry no `aud`; the origin check is `azp`, below.
        validation.validate_aud = false;
        validation.validate_nbf = true;
        // Clerk rotates the session token roughly every 60s. A little leeway
        // absorbs clock skew between us and Clerk without meaningfully widening
        // the window.
        validation.leeway = 30;

        Self {
            jwks_url: config.jwks_url(),
            authorized_parties: config.clerk_authorized_parties.clone(),
            validation,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .expect("failed to build http client"),
            cache: RwLock::new(None),
        }
    }

    /// Verifies signature, issuer, expiry and authorized party, returning the
    /// claims. Every failure path collapses to [`AppError::Unauthorized`] so the
    /// caller cannot distinguish "bad signature" from "expired" from "wrong iss".
    pub async fn verify(&self, token: &str) -> Result<ClerkClaims, AppError> {
        let header = jsonwebtoken::decode_header(token).map_err(|_| AppError::Unauthorized)?;
        let kid = header.kid.ok_or(AppError::Unauthorized)?;

        let key = self.decoding_key(&kid).await?;

        let data = jsonwebtoken::decode::<ClerkClaims>(token, &key, &self.validation)
            .map_err(|_| AppError::Unauthorized)?;

        if !self.authorized_parties.is_empty() {
            let azp = data.claims.azp.as_deref().unwrap_or_default();
            if !self.authorized_parties.iter().any(|p| p == azp) {
                tracing::warn!(%azp, "rejecting token with unrecognised azp");
                return Err(AppError::Unauthorized);
            }
        }

        Ok(data.claims)
    }

    async fn decoding_key(&self, kid: &str) -> Result<DecodingKey, AppError> {
        {
            let guard = self.cache.read().await;
            if let Some(cached) = guard.as_ref()
                && cached.fetched_at.elapsed() < JWKS_TTL
                && let Some(key) = cached.keys.get(kid)
            {
                return Ok(key.clone());
            }
        }

        self.refetch(kid).await
    }

    /// Refetches the key set, rate-limited so an unknown `kid` cannot be used to
    /// hammer Clerk.
    async fn refetch(&self, kid: &str) -> Result<DecodingKey, AppError> {
        let mut guard = self.cache.write().await;

        // Another task may have refetched while we waited for the write lock.
        if let Some(cached) = guard.as_ref() {
            if cached.fetched_at.elapsed() < JWKS_TTL
                && let Some(key) = cached.keys.get(kid)
            {
                return Ok(key.clone());
            }
            if cached.last_refetch_attempt.elapsed() < MIN_REFETCH_INTERVAL {
                return Err(AppError::Unauthorized);
            }
        }

        let now = Instant::now();
        let fetched = self.fetch_jwks().await;

        match fetched {
            Ok(keys) => {
                let key = keys.get(kid).cloned();
                *guard = Some(CachedKeys {
                    keys,
                    fetched_at: now,
                    last_refetch_attempt: now,
                });
                key.ok_or(AppError::Unauthorized)
            }
            Err(err) => {
                tracing::error!(?err, "failed to fetch Clerk JWKS");
                // Record the attempt so a failing Clerk does not turn every
                // request into an outbound fetch.
                if let Some(cached) = guard.as_mut() {
                    cached.last_refetch_attempt = now;
                }
                Err(AppError::Unauthorized)
            }
        }
    }

    async fn fetch_jwks(&self) -> anyhow::Result<HashMap<String, DecodingKey>> {
        let set: JwkSet = self
            .http
            .get(&self.jwks_url)
            .send()
            .await
            .context("requesting JWKS")?
            .error_for_status()
            .context("JWKS responded with an error status")?
            .json()
            .await
            .context("parsing JWKS")?;

        let mut keys = HashMap::new();
        for jwk in &set.keys {
            let Some(kid) = jwk.common.key_id.clone() else {
                continue;
            };
            match DecodingKey::from_jwk(jwk) {
                Ok(key) => {
                    keys.insert(kid, key);
                }
                Err(err) => tracing::warn!(%kid, ?err, "skipping unusable JWK"),
            }
        }

        anyhow::ensure!(!keys.is_empty(), "JWKS contained no usable keys");
        Ok(keys)
    }
}
