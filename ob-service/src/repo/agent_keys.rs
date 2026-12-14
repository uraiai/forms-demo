// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Long-lived API keys for machine callers.
//!
//! The odd one out in this module. Every other repository takes an `&OrgId`
//! that only `crate::auth` can mint, because the caller's org is already known
//! by the time a query runs. Here the whole point of the lookup is to *learn*
//! the org from the credential, so [`resolve`] takes a bare secret and is the
//! one function that may not be given a scope. It is called from
//! `crate::auth::agent` and nowhere else.

use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::ids::OrgId;
use crate::auth::token::{self, Token};

/// What a verified key proves. Deliberately narrow: an id for the audit trail,
/// and the org and role the bearer acts with.
pub struct ResolvedKey {
    pub id: Uuid,
    pub clerk_org_id: String,
    pub role: String,
    pub created_by_clerk_user_id: String,
}

/// A key as the settings list shows it. Never carries the secret.
#[derive(serde::Serialize)]
pub struct ApiKey {
    pub id: Uuid,
    pub name: String,
    pub prefix: String,
    pub role: String,
    pub created_by_clerk_user_id: String,
    pub expires_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

/// The visible head of a secret, stored so a key is identifiable in a list.
///
/// Short on purpose. It is enough to tell two keys apart and useless for
/// replay; a longer prefix would start being a meaningful fraction of the
/// secret in a database backup.
const PREFIX_LEN: usize = 14;

pub const SECRET_PREFIX: &str = "ob_sk_";

/// Mints a key, stores its hash, and returns the row plus the one and only
/// copy of the secret.
///
/// `role` is captured now rather than read from Clerk at use time, so a key
/// cannot gain privileges because its creator was later promoted.
pub async fn create(
    db: &PgPool,
    org: &OrgId,
    created_by: &str,
    name: &str,
    role: &str,
    expires_at: Option<DateTime<Utc>>,
) -> sqlx::Result<(ApiKey, String)> {
    let Token { secret, .. } = token::mint();
    let secret = format!("{SECRET_PREFIX}{secret}");
    // Hash the full wire value, prefix included, so what the caller presents is
    // exactly what gets hashed at lookup and there is no place for the two to
    // disagree. `mint`'s own hash is of the unprefixed half and is discarded.
    let hash = token::hash(&secret);
    let prefix: String = secret.chars().take(PREFIX_LEN).collect();

    let key = sqlx::query_as!(
        ApiKey,
        r#"INSERT INTO agent_api_keys
               (clerk_org_id, name, token_hash, prefix, role,
                created_by_clerk_user_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, name, prefix, role, created_by_clerk_user_id,
                     expires_at, revoked_at, last_used_at, created_at"#,
        org.as_str(),
        name,
        hash,
        prefix,
        role,
        created_by,
        expires_at,
    )
    .fetch_one(db)
    .await?;

    Ok((key, secret))
}

pub async fn list(db: &PgPool, org: &OrgId) -> sqlx::Result<Vec<ApiKey>> {
    sqlx::query_as!(
        ApiKey,
        r#"SELECT id, name, prefix, role, created_by_clerk_user_id,
                  expires_at, revoked_at, last_used_at, created_at
           FROM agent_api_keys
           WHERE clerk_org_id = $1
           ORDER BY created_at DESC"#,
        org.as_str()
    )
    .fetch_all(db)
    .await
}

/// Revokes a key. Scoped by org, so a foreign id is simply absent.
pub async fn revoke(db: &PgPool, org: &OrgId, id: Uuid) -> sqlx::Result<Option<ApiKey>> {
    sqlx::query_as!(
        ApiKey,
        r#"UPDATE agent_api_keys
           SET revoked_at = now()
           WHERE id = $1 AND clerk_org_id = $2 AND revoked_at IS NULL
           RETURNING id, name, prefix, role, created_by_clerk_user_id,
                     expires_at, revoked_at, last_used_at, created_at"#,
        id,
        org.as_str()
    )
    .fetch_optional(db)
    .await
}

/// Looks a key up by its secret, refusing revoked and expired rows in the
/// query rather than in Rust.
///
/// Doing the liveness check in SQL matters: a row that fails it must be
/// indistinguishable from a row that does not exist, and a caller that reads
/// the row first and checks second eventually forgets the second half.
pub async fn resolve(db: &PgPool, secret: &str) -> sqlx::Result<Option<ResolvedKey>> {
    let hash = token::hash(secret);

    sqlx::query_as!(
        ResolvedKey,
        r#"SELECT id, clerk_org_id, role, created_by_clerk_user_id
           FROM agent_api_keys
           WHERE token_hash = $1
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > now())"#,
        hash
    )
    .fetch_optional(db)
    .await
}

/// Records use, best-effort.
///
/// Deliberately not part of [`resolve`]'s transaction and deliberately not
/// awaited for correctness: a write failure here must never turn a valid
/// credential into a 500. It exists so an audit can ask "is this key still
/// live" before somebody revokes it.
pub async fn touch(db: &PgPool, id: Uuid) {
    let _ = sqlx::query!(
        "UPDATE agent_api_keys SET last_used_at = now() WHERE id = $1",
        id
    )
    .execute(db)
    .await;
}
