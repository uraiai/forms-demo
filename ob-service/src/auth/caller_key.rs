// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The second factor on a session token: proof the caller is our Urai agent.
//!
//! A session token travels to the browser as a widget var, and it now lives an
//! hour and a half, because an agent turn keeps the token it started with for
//! the whole turn. Anything that can read the page -- a browser extension, a
//! copied devtools value -- can therefore hold a working credential for that
//! long. The token alone is not enough to act on it.
//!
//! `AGENT_CALLER_KEY` is a secret shared by this service and the Urai agent and
//! nothing else; in Urai's secret store it is named `URAI_FORMS_KEY`. The agent
//! library reads it from there and sends it as `X-API-Key` on every request; it never reaches a var, a loader or a browser.
//! A session token presented without it is refused, so a token lifted from the
//! page is worth nothing outside Urai's sandbox.
//!
//! Only session tokens need it -- team and participant alike, since both reach
//! the browser. Clerk tokens are the browser's own credential, and `ob_sk_` API
//! keys are already secrets that no browser mints or sees.

use axum::http::HeaderMap;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq as _;

use crate::config::Config;
use crate::error::AppError;

/// The header the agent library sends the shared secret in.
pub const HEADER: &str = "x-api-key";

/// Refuses a session token that arrived without the shared secret.
///
/// Call this only once the token itself has verified, so "wrong key" is never
/// reported for a request that was not ours to begin with.
pub fn require(config: &Config, headers: &HeaderMap) -> Result<(), AppError> {
    let presented = headers
        .get(HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");

    if matches(&config.agent_caller_key, presented) {
        return Ok(());
    }

    // A valid token without the key is either a misconfigured agent or a token
    // being used somewhere other than Urai. Both are worth seeing in the logs.
    tracing::warn!(
        key_present = !presented.is_empty(),
        "agent session token refused: missing or wrong caller key"
    );
    Err(AppError::CallerKeyRejected)
}

/// Compares digests rather than the strings, so the comparison takes the same
/// time whatever the lengths and however many leading bytes agree.
fn matches(expected: &str, presented: &str) -> bool {
    if presented.is_empty() {
        return false;
    }
    let a = Sha256::digest(expected.as_bytes());
    let b = Sha256::digest(presented.as_bytes());
    a.ct_eq(&b).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(key: Option<&str>) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Some(k) = key {
            h.insert(HEADER, k.parse().unwrap());
        }
        h
    }

    fn config() -> Config {
        Config {
            agent_caller_key: "the-shared-secret".into(),
            ..Config::for_test()
        }
    }

    #[test]
    fn the_right_key_is_accepted() {
        assert!(require(&config(), &headers(Some("the-shared-secret"))).is_ok());
    }

    #[test]
    fn surrounding_whitespace_is_ignored() {
        assert!(require(&config(), &headers(Some(" the-shared-secret "))).is_ok());
    }

    #[test]
    fn a_missing_key_is_refused() {
        assert!(matches!(
            require(&config(), &headers(None)),
            Err(AppError::CallerKeyRejected)
        ));
    }

    #[test]
    fn a_wrong_or_empty_key_is_refused() {
        for key in ["the-shared-secre", "the-shared-secretX", ""] {
            assert!(
                matches!(
                    require(&config(), &headers(Some(key))),
                    Err(AppError::CallerKeyRejected)
                ),
                "{key:?} was accepted"
            );
        }
    }
}
