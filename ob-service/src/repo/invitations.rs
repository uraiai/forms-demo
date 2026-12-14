// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use chrono::{DateTime, Duration, Utc};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::ids::OrgId;
use crate::auth::token::{self, Token};
use crate::domain::pipeline::LifecycleStatus;
use crate::repo::cards;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Invitation {
    pub id: Uuid,
    pub form_id: Uuid,
    pub email: String,
    pub status: String,
    /// `team` when a member sent it, `self` when the participant asked for it
    /// through a public form's join link.
    pub source: String,
    pub opened_at: Option<DateTime<Utc>>,
    pub send_count: i32,
    pub last_sent_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

/// Emails are normalized here rather than by the database, because `citext`
/// has no sqlx Rust mapping; a CHECK constraint enforces the invariant.
pub fn normalize_email(raw: &str) -> String {
    raw.trim().to_lowercase()
}

/// Who asked for an invitation. Stored as `invitations.source`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Team,
    SelfService,
}

impl Source {
    fn as_str(self) -> &'static str {
        match self {
            Self::Team => "team",
            Self::SelfService => "self",
        }
    }
}

pub async fn list(db: &PgPool, org: &OrgId, form_id: Uuid) -> sqlx::Result<Vec<Invitation>> {
    sqlx::query_as!(
        Invitation,
        r#"SELECT id, form_id, email, status, source, opened_at, send_count, last_sent_at, created_at
           FROM invitations
           WHERE clerk_org_id = $1 AND form_id = $2
           ORDER BY created_at DESC"#,
        org.as_str(),
        form_id
    )
    .fetch_all(db)
    .await
}

pub enum CreateOutcome {
    Created {
        invitation: Invitation,
        secret: String,
    },
    /// A live invitation for this address already exists. The partial unique
    /// index allows re-inviting a revoked address, but not double-inviting a
    /// live one.
    AlreadyInvited,
    Suppressed,
}

/// Transactional because the invitation and its board card are one fact: a card
/// that failed to appear would leave somebody invited but invisible to the team
/// tracking them, with nothing to reconcile it against later.
pub async fn create(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    email: &str,
    source: Source,
) -> sqlx::Result<CreateOutcome> {
    let email = normalize_email(email);
    let mut tx = db.begin().await?;

    let suppressed =
        sqlx::query_scalar!("SELECT 1 FROM email_suppressions WHERE email = $1", email)
            .fetch_optional(&mut *tx)
            .await?;
    if suppressed.is_some() {
        return Ok(CreateOutcome::Suppressed);
    }

    let Token { secret, hash } = token::mint();

    let row = sqlx::query_as!(
        Invitation,
        r#"INSERT INTO invitations (form_id, clerk_org_id, email, token_hash, source)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT DO NOTHING
           RETURNING id, form_id, email, status, source, opened_at, send_count, last_sent_at, created_at"#,
        form_id,
        org.as_str(),
        email,
        hash,
        source.as_str()
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(invitation) = row else {
        return Ok(CreateOutcome::AlreadyInvited);
    };

    cards::create_for_invitation(&mut tx, org, form_id, invitation.id, &email).await?;

    tx.commit().await?;
    Ok(CreateOutcome::Created { invitation, secret })
}

/// Marks an invitation as sent. Recorded in the same transaction as the
/// delivery row so a send is never counted without a trace of it.
pub async fn record_delivery(
    tx: &mut Transaction<'_, Postgres>,
    invitation_id: Uuid,
    kind: &str,
    result: Result<String, String>,
) -> sqlx::Result<()> {
    let (status, message_id, error) = match result {
        Ok(id) => ("sent", Some(id), None),
        Err(e) => ("failed", None, Some(e)),
    };

    sqlx::query!(
        r#"INSERT INTO invitation_deliveries
             (invitation_id, kind, status, smtp_message_id, error)
           VALUES ($1, $2, $3, $4, $5)"#,
        invitation_id,
        kind,
        status,
        message_id,
        error
    )
    .execute(&mut **tx)
    .await?;

    if status == "sent" {
        sqlx::query!(
            r#"UPDATE invitations
               SET send_count = send_count + 1, last_sent_at = now()
               WHERE id = $1"#,
            invitation_id
        )
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

/// Revoking must cascade to live sessions in the same transaction, or revoke is
/// a no-op for anyone already holding a cookie.
pub async fn revoke(db: &PgPool, org: &OrgId, invitation_id: Uuid) -> sqlx::Result<bool> {
    let mut tx = db.begin().await?;

    let updated = sqlx::query_scalar!(
        r#"UPDATE invitations SET status = 'revoked'
           WHERE clerk_org_id = $1 AND id = $2 AND status <> 'revoked'
           RETURNING id"#,
        org.as_str(),
        invitation_id
    )
    .fetch_optional(&mut *tx)
    .await?;

    if updated.is_none() {
        return Ok(false);
    }

    sqlx::query!(
        r#"UPDATE participant_sessions SET revoked_at = now()
           WHERE invitation_id = $1 AND revoked_at IS NULL"#,
        invitation_id
    )
    .execute(&mut *tx)
    .await?;

    // A withdrawn invitation must leave the board too, or the board reports a
    // number the analytics funnel -- which filters revoked on every stage --
    // disagrees with. `revoked` maps to no column by default, so the card lands
    // in the tray rather than vanishing.
    cards::sync_lifecycle(&mut tx, invitation_id, LifecycleStatus::Revoked).await?;

    tx.commit().await?;
    Ok(true)
}

pub enum ResendOutcome {
    Ready {
        email: String,
        secret: String,
    },
    NotFound,
    /// The resend button is otherwise an email-bomb relay pointed at any
    /// address a form owner can type.
    RateLimited,
}

/// Issues a **fresh** token and re-sends the link.
///
/// Only the hash of a token is stored, so the original secret cannot be
/// recovered to re-send it -- rotation is the only option. That is safe: the
/// invitation token authenticates the *initial exchange* only. Anyone who has
/// already opened their link holds a cookie session that does not depend on it,
/// so a half-finished draft survives a resend untouched. The single person
/// affected is someone sitting on an unused older email, and they now have a
/// newer one.
pub async fn rotate_for_resend(
    db: &PgPool,
    org: &OrgId,
    invitation_id: Uuid,
) -> sqlx::Result<ResendOutcome> {
    let Token { secret, hash } = token::mint();

    let row = sqlx::query!(
        r#"UPDATE invitations
           SET token_hash = $3
           WHERE clerk_org_id = $1
             AND id = $2
             AND status <> 'revoked'
             AND send_count < 10
             AND (last_sent_at IS NULL OR last_sent_at < now() - interval '5 minutes')
           RETURNING email"#,
        org.as_str(),
        invitation_id,
        hash
    )
    .fetch_optional(db)
    .await?;

    match row {
        Some(r) => Ok(ResendOutcome::Ready {
            email: r.email,
            secret,
        }),
        None => {
            // Distinguish "no such invitation" from "asked again too soon", so
            // the UI can say something useful.
            let exists = sqlx::query_scalar!(
                r#"SELECT 1 FROM invitations
                   WHERE clerk_org_id = $1 AND id = $2 AND status <> 'revoked'"#,
                org.as_str(),
                invitation_id
            )
            .fetch_optional(db)
            .await?;

            Ok(if exists.is_some() {
                ResendOutcome::RateLimited
            } else {
                ResendOutcome::NotFound
            })
        }
    }
}

pub enum JoinOutcome {
    /// A link goes out: `kind` is `invite` for a new invitation and `reminder`
    /// for a fresh token on one that already existed.
    Send {
        invitation_id: Uuid,
        secret: String,
        kind: &'static str,
    },
    /// Nothing is sent. The caller must answer exactly as it does for `Send`,
    /// or the join form becomes a way to ask who has been invited.
    Quiet,
}

/// Somebody asked a public form for a link to their own address.
///
/// Every branch ends in an email to that address or in nothing, never in a
/// session: whoever typed it has proven nothing until they open the link, which
/// is what keeps "invited against a validated email" true for a public form.
///
///   * a live invitation already exists -- a member's or an earlier request --
///     so its token is rotated and re-sent, under the same rate limit as the
///     team's Resend button. Otherwise the join form would be an unmetered way
///     to fill somebody's inbox.
///   * the address was revoked and never re-invited: nothing. A member withdrew
///     this person, and the public link must not quietly undo that.
///   * otherwise a new invitation, and its board card, exactly as a member's.
pub async fn join(
    db: &PgPool,
    org: &OrgId,
    form_id: Uuid,
    email: &str,
) -> sqlx::Result<JoinOutcome> {
    let email = normalize_email(email);

    let existing = sqlx::query!(
        r#"SELECT id, status FROM invitations
           WHERE clerk_org_id = $1 AND form_id = $2 AND email = $3
           ORDER BY (status <> 'revoked') DESC
           LIMIT 1"#,
        org.as_str(),
        form_id,
        email
    )
    .fetch_optional(db)
    .await?;

    match existing {
        Some(row) if row.status == "revoked" => Ok(JoinOutcome::Quiet),
        Some(row) => Ok(match rotate_for_resend(db, org, row.id).await? {
            ResendOutcome::Ready { secret, .. } => JoinOutcome::Send {
                invitation_id: row.id,
                secret,
                kind: "reminder",
            },
            ResendOutcome::RateLimited | ResendOutcome::NotFound => JoinOutcome::Quiet,
        }),
        None => Ok(
            match create(db, org, form_id, &email, Source::SelfService).await? {
                CreateOutcome::Created { invitation, secret } => JoinOutcome::Send {
                    invitation_id: invitation.id,
                    secret,
                    kind: "invite",
                },
                // Lost a race with a second request for the same address, whose
                // email is already on its way.
                CreateOutcome::AlreadyInvited | CreateOutcome::Suppressed => JoinOutcome::Quiet,
            },
        ),
    }
}

/// Session lifetime is rolling: returning inside the window extends it, which is
/// what makes "close the browser and come back later" actually work.
pub fn session_expiry(days: i64) -> DateTime<Utc> {
    Utc::now() + Duration::days(days)
}
