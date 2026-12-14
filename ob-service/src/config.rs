// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use std::net::SocketAddr;

use anyhow::{Context as _, bail};
use base64::Engine as _;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: SocketAddr,
    /// Clerk Frontend API origin, e.g. `https://your-app-42.clerk.accounts.dev`.
    /// JWKS is fetched from `{issuer}/.well-known/jwks.json` and every token's
    /// `iss` claim must equal this exactly.
    pub clerk_issuer: String,
    /// Origins allowed in a token's `azp` claim. Empty disables the check, which
    /// is only appropriate in local development.
    pub clerk_authorized_parties: Vec<String>,

    /// Where participant links point. Must be the origin a participant's browser
    /// can reach, which in development is the vite server, not this service.
    pub public_base_url: String,
    /// One URL covers Mailpit and a real relay; the scheme picks the transport.
    pub smtp_url: String,
    pub mail_from: String,
    /// How long a participant's cookie session lives before it must be renewed
    /// by activity. Rolling, so returning within the window extends it.
    pub participant_session_days: i64,

    /// Object storage for attachments: Garage over S3 locally, GCS in production.
    pub storage: StorageConfig,
    /// Hard ceiling on one uploaded file, whatever a field's own
    /// `max_size_bytes` says. The request body limit is set from this, so a
    /// larger upload is refused before it is read rather than after.
    pub max_upload_bytes: usize,

    /// HS256 signing key for agent session tokens. Ours alone -- this service
    /// both mints and verifies, so a shared symmetric secret is the right
    /// shape; it would have to become RS256/ES256 the day something else needs
    /// to verify one.
    ///
    /// Rotating it invalidates every live agent token, which is the intended
    /// emergency control. Routine rotation would need an overlap window
    /// accepting both the old and the new key; there is no such window today.
    pub agent_token_secret: String,
    /// The secret the Urai agent sends as `X-API-Key` alongside a session
    /// token. Shared with Urai's secret store and nothing else, so a token read
    /// out of the page cannot be used from anywhere but the agent. Required:
    /// the session token is browser-visible for an hour and a half, and without
    /// this it would be the whole credential. See [`crate::auth::caller_key`].
    pub agent_caller_key: String,
    /// How long a minted agent token lives, team side and participant side
    /// alike. Ninety minutes by default. It travels to the browser as a widget
    /// var, so it is readable by whoever holds the page, which argues for
    /// short -- but Urai hands the agent the token once per turn, and a turn
    /// can run 15-30 minutes. Both chats refresh at a third of this, so a turn
    /// starts with at least two thirds of it: an hour, at the default.
    pub agent_session_ttl_secs: i64,

    /// Organization-wide write authority over Urai knowledge collections. The
    /// opposite of `URAI_WIDGET_TOKEN` in every way that matters: that one is
    /// public because it decides nothing, and this one decides everything, so
    /// it never leaves this process -- not to a var, not to a loader, not to a
    /// browser.
    ///
    /// `None` turns response knowledge off entirely: nothing is indexed and the
    /// response page hides its chat. A checkout without a Urai account must
    /// still be able to serve forms.
    pub urai_api_key: Option<String>,
    /// Base URL of the Knowledge API, without a trailing slash.
    ///
    /// **Derived from `URAI_CHAT_BASE_URL`** when that is set, for the same
    /// reason `clerk_issuer` is derived from the publishable key: these two
    /// must name the same Urai deployment, and disagreeing produces no error
    /// anywhere. The collections would be created on one deployment and mounted
    /// by a widget talking to another, where the ids do not exist -- and a
    /// widget whose scope resolves to nothing does not fail, it just answers
    /// from no documents.
    pub urai_knowledge_base_url: String,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            database_url: required("DATABASE_URL")?,
            bind_addr: std::env::var("BIND_ADDR")
                .unwrap_or_else(|_| "127.0.0.1:8888".to_string())
                .parse()?,
            clerk_issuer: clerk_issuer_from_env()?,
            clerk_authorized_parties: std::env::var("CLERK_AUTHORIZED_PARTIES")
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect(),
            public_base_url: std::env::var("PUBLIC_BASE_URL")
                .unwrap_or_else(|_| "http://localhost:5787".to_string())
                .trim_end_matches('/')
                .to_string(),
            smtp_url: std::env::var("SMTP_URL")
                .unwrap_or_else(|_| "smtp://localhost:1025".to_string()),
            mail_from: std::env::var("MAIL_FROM")
                .unwrap_or_else(|_| "Onboarding <onboarding@example.com>".to_string()),
            participant_session_days: std::env::var("PARTICIPANT_SESSION_DAYS")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(30),
            storage: storage_config(|key| std::env::var(key).ok())?,
            max_upload_bytes: std::env::var("MAX_UPLOAD_BYTES")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(10 * 1024 * 1024),
            agent_token_secret: required("AGENT_TOKEN_SECRET")?,
            agent_caller_key: agent_caller_key_from_env()?,
            agent_session_ttl_secs: std::env::var("AGENT_SESSION_TTL_SECS")
                .ok()
                .and_then(|v| v.parse().ok())
                // Long enough that a turn starting on a token the page has held
                // for a third of its life still has an hour: Urai hands the
                // agent the token once per turn, and turns run 15-30 minutes.
                .unwrap_or(5400),
            urai_api_key: std::env::var("URAI_API_KEY")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty()),
            urai_knowledge_base_url: urai_knowledge_base_url_from_env(),
        })
    }

    pub fn jwks_url(&self) -> String {
        format!("{}/.well-known/jwks.json", self.clerk_issuer)
    }

    /// A config with every field filled in, for tests that need one field and
    /// do not care about the rest. Test-only: production config always comes
    /// from the environment, so a missing variable fails at boot rather than at
    /// the first request that happens to read it.
    #[cfg(test)]
    pub fn for_test() -> Self {
        Self {
            database_url: "postgres://localhost/test".into(),
            bind_addr: "127.0.0.1:0".parse().unwrap(),
            clerk_issuer: "https://test.clerk.accounts.dev".into(),
            clerk_authorized_parties: Vec::new(),
            public_base_url: "http://localhost:5787".into(),
            smtp_url: "smtp://localhost:1025".into(),
            mail_from: "Onboarding <onboarding@example.com>".into(),
            participant_session_days: 30,
            storage: StorageConfig::S3 {
                endpoint: "http://127.0.0.1:3900".into(),
                region: "garage".into(),
                bucket: "onboarding-attachments".into(),
                access_key_id: "test".into(),
                secret_access_key: "test".into(),
                path_style: true,
            },
            max_upload_bytes: 10 * 1024 * 1024,
            agent_token_secret: "test-agent-secret".into(),
            agent_caller_key: "test-caller-key".into(),
            agent_session_ttl_secs: 600,
            urai_api_key: None,
            urai_knowledge_base_url: "https://chat.app.urai.dev/api/v1/knowledge".into(),
        }
    }
}

/// Where attachment bytes live, chosen by `STORAGE_BACKEND`.
#[derive(Debug, Clone)]
pub enum StorageConfig {
    /// Any S3-compatible store; Garage in local development. The default, so a
    /// checkout with only the `S3_*` variables from `.envrc` keeps working.
    S3 {
        /// Empty means "the SDK's default", which is real AWS S3.
        endpoint: String,
        region: String,
        bucket: String,
        access_key_id: String,
        secret_access_key: String,
        /// Garage on localhost has no wildcard DNS, so addressing is path-style.
        path_style: bool,
    },
    /// Google Cloud Storage through its own API, not the S3 interop one.
    ///
    /// Carries no credentials, on purpose. `object_store` resolves them itself:
    /// a service-account file named by `GOOGLE_SERVICE_ACCOUNT` or
    /// `GOOGLE_APPLICATION_CREDENTIALS` if set, then gcloud's application-default
    /// credentials, then the GCE metadata server. On the production VM that last
    /// step is the instance service account, so no key exists to leak or rotate.
    Gcs { bucket: String },
}

impl StorageConfig {
    /// The bucket as a URL, for log lines and error messages.
    pub fn location(&self) -> String {
        match self {
            Self::S3 { bucket, .. } => format!("s3://{bucket}"),
            Self::Gcs { bucket } => format!("gs://{bucket}"),
        }
    }
}

/// Reads storage settings through `var` rather than `std::env` directly, so the
/// backend selection is testable without mutating the process environment.
///
/// Only the selected backend's variables are required: a GCS deployment must not
/// need S3 keys to boot, and a local checkout must not need a GCS bucket.
fn storage_config(var: impl Fn(&str) -> Option<String>) -> anyhow::Result<StorageConfig> {
    let required = |key: &str| {
        var(key)
            .filter(|v| !v.trim().is_empty())
            .ok_or_else(|| anyhow::anyhow!("{key} must be set"))
    };

    match var("STORAGE_BACKEND").unwrap_or_default().trim() {
        "" | "s3" => Ok(StorageConfig::S3 {
            endpoint: var("S3_ENDPOINT")
                .unwrap_or_else(|| "http://127.0.0.1:3900".to_string())
                .trim_end_matches('/')
                .to_string(),
            region: var("S3_REGION").unwrap_or_else(|| "garage".to_string()),
            bucket: var("S3_BUCKET").unwrap_or_else(|| "onboarding-attachments".to_string()),
            access_key_id: required("S3_ACCESS_KEY_ID")?,
            secret_access_key: required("S3_SECRET_ACCESS_KEY")?,
            path_style: var("S3_PATH_STYLE")
                .map(|v| v != "false" && v != "0")
                .unwrap_or(true),
        }),
        "gcs" => Ok(StorageConfig::Gcs {
            bucket: required("GCS_BUCKET")?
                .trim()
                .trim_start_matches("gs://")
                .trim_end_matches('/')
                .to_string(),
        }),
        other => bail!("STORAGE_BACKEND must be `s3` or `gcs`, not `{other}`"),
    }
}

/// Prefers an explicit `URAI_KNOWLEDGE_BASE_URL`, then the chat origin the
/// frontend is pointed at, then the hosted deployment.
///
/// Both processes run under the same environment, so deriving this is what
/// keeps "which Urai" a single decision. Pointing the widget at a local
/// Urai and leaving this at the hosted default is otherwise a silent
/// failure: every push succeeds, every mount resolves to nothing, and the
/// agent politely answers from no documents at all.
fn urai_knowledge_base_url_from_env() -> String {
    const KNOWLEDGE_PATH: &str = "/api/v1/knowledge";

    if let Ok(explicit) = std::env::var("URAI_KNOWLEDGE_BASE_URL")
        && !explicit.trim().is_empty()
    {
        return explicit.trim().trim_end_matches('/').to_string();
    }

    match std::env::var("URAI_CHAT_BASE_URL") {
        Ok(chat) if !chat.trim().is_empty() => {
            format!("{}{KNOWLEDGE_PATH}", chat.trim().trim_end_matches('/'))
        }
        _ => format!("https://chat.app.urai.dev{KNOWLEDGE_PATH}"),
    }
}

/// Prefers an explicit `CLERK_ISSUER`, but falls back to deriving it from
/// `CLERK_PUBLISHABLE_KEY`.
///
/// The publishable key already names the instance, so deriving it removes a real
/// footgun: two variables that must agree, where disagreeing produces a blanket
/// 401 with nothing in the logs pointing at the cause.
fn clerk_issuer_from_env() -> anyhow::Result<String> {
    if let Ok(issuer) = std::env::var("CLERK_ISSUER")
        && !issuer.trim().is_empty()
    {
        return Ok(issuer.trim().trim_end_matches('/').to_string());
    }

    let key = std::env::var("CLERK_PUBLISHABLE_KEY").map_err(|_| {
        anyhow::anyhow!("set CLERK_ISSUER, or CLERK_PUBLISHABLE_KEY to derive it from")
    })?;

    Ok(format!("https://{}", frontend_api_domain(&key)?))
}

/// A Clerk publishable key is `pk_test_<base64(domain$)>` / `pk_live_<...>`.
fn frontend_api_domain(publishable_key: &str) -> anyhow::Result<String> {
    let body = publishable_key
        .strip_prefix("pk_test_")
        .or_else(|| publishable_key.strip_prefix("pk_live_"))
        .context("CLERK_PUBLISHABLE_KEY must start with pk_test_ or pk_live_")?;

    let decoded = base64::engine::general_purpose::STANDARD_NO_PAD
        .decode(body.trim_end_matches('='))
        .context("CLERK_PUBLISHABLE_KEY is not valid base64")?;

    let domain = String::from_utf8(decoded)
        .context("CLERK_PUBLISHABLE_KEY does not decode to text")?
        .trim_end_matches('$')
        .to_string();

    if domain.is_empty() {
        bail!("CLERK_PUBLISHABLE_KEY decoded to an empty domain");
    }

    Ok(domain)
}

/// Blank is refused at boot rather than accepted: a service that booted with
/// an empty key would refuse every agent call, and say so only in the agent.
fn agent_caller_key_from_env() -> anyhow::Result<String> {
    let key = required("AGENT_CALLER_KEY")?.trim().to_string();
    if key.is_empty() {
        bail!("AGENT_CALLER_KEY must not be blank");
    }
    Ok(key)
}

fn required(key: &str) -> anyhow::Result<String> {
    std::env::var(key).map_err(|_| anyhow::anyhow!("{key} must be set"))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{StorageConfig, frontend_api_domain, storage_config};

    fn storage_from(pairs: &[(&str, &str)]) -> anyhow::Result<StorageConfig> {
        let env: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        storage_config(|key| env.get(key).cloned())
    }

    #[test]
    fn storage_defaults_to_s3_for_local_garage() {
        let storage = storage_from(&[("S3_ACCESS_KEY_ID", "k"), ("S3_SECRET_ACCESS_KEY", "s")])
            .unwrap();
        assert!(matches!(storage, StorageConfig::S3 { path_style: true, .. }));
        assert_eq!(storage.location(), "s3://onboarding-attachments");
    }

    #[test]
    fn gcs_needs_a_bucket_and_no_s3_keys() {
        let storage =
            storage_from(&[("STORAGE_BACKEND", "gcs"), ("GCS_BUCKET", "gs://attachments/")])
                .unwrap();
        assert_eq!(storage.location(), "gs://attachments");

        let err = storage_from(&[("STORAGE_BACKEND", "gcs")]).unwrap_err();
        assert!(err.to_string().contains("GCS_BUCKET"));
    }

    #[test]
    fn s3_still_requires_its_keys() {
        let err = storage_from(&[("STORAGE_BACKEND", "s3")]).unwrap_err();
        assert!(err.to_string().contains("S3_ACCESS_KEY_ID"));
    }

    #[test]
    fn rejects_an_unknown_storage_backend() {
        let err = storage_from(&[("STORAGE_BACKEND", "azure")]).unwrap_err();
        assert!(err.to_string().contains("STORAGE_BACKEND"));
    }

    #[test]
    fn derives_the_frontend_api_domain_from_a_publishable_key() {
        // base64("legal-mastodon-3973.clerk.accounts.dev$")
        let key = "pk_test_bGVnYWwtbWFzdG9kb24tMzk3My5jbGVyay5hY2NvdW50cy5kZXYk";
        assert_eq!(
            frontend_api_domain(key).unwrap(),
            "legal-mastodon-3973.clerk.accounts.dev"
        );
    }

    #[test]
    fn rejects_a_key_without_a_known_prefix() {
        assert!(frontend_api_domain("sk_test_whatever").is_err());
    }
}
