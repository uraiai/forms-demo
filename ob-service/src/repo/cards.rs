// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Cards on a board, and the two things that move them.
//!
//! Team-side and therefore `OrgId`-scoped like the rest of this module tree,
//! with one deliberate exception: [`sync_lifecycle`] is keyed by invitation and
//! takes no `OrgId`, because it is called from inside the *participant's* own
//! transaction, where no Clerk credential exists. It is safe without one — it
//! resolves everything it touches from the invitation row itself and can only
//! ever reach the single card that invitation owns.

use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::ids::{ClerkUserId, OrgId};
use crate::domain::pipeline::{self, LifecycleStatus, POSITION_STRIDE, Renumber};

#[derive(Debug, Clone, serde::Serialize)]
pub struct Card {
    pub id: Uuid,
    pub form_id: Uuid,
    pub form_title: String,
    pub invitation_id: Uuid,
    pub email: String,
    pub lifecycle_status: String,
    /// NULL when the card's status maps to no column, i.e. the owner has hidden
    /// it. The board shows these in a tray rather than losing them.
    pub stage_id: Option<Uuid>,
    pub auto_tracked: bool,
    pub position: i32,
    pub priority: String,
    pub entered_stage_at: DateTime<Utc>,
    /// A revoked invitation keeps its card, so the board can explain why
    /// somebody stopped rather than dropping them silently.
    pub invitation_status: String,
    pub submission_id: Option<Uuid>,
    pub submitted_at: Option<DateTime<Utc>>,
    pub notes: i64,
    pub label_ids: Vec<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Note {
    pub id: Uuid,
    pub author_clerk_user_id: String,
    pub body: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Transition {
    pub id: Uuid,
    pub from_stage_id: Option<Uuid>,
    pub to_stage_id: Option<Uuid>,
    /// NULL means the service moved it. That is also how "how much of this
    /// pipeline runs itself" gets answered.
    pub moved_by_clerk_user_id: Option<String>,
    pub occurred_at: DateTime<Utc>,
}

/// Where a drag is asking to put a card: which column, and between which two of
/// its cards. Neighbours rather than a position -- an integer from a browser is
/// a guess at an ordering it may no longer be looking at.
pub struct Drop {
    pub stage_id: Uuid,
    pub before: Option<Uuid>,
    pub after: Option<Uuid>,
}

/// Outcome of a drag, so the handler can turn a board that moved under the
/// user's pointer into a 409 rather than dropping the card somewhere arbitrary.
pub enum MoveOutcome {
    Moved(Box<Card>),
    /// No such card on this board, or the target stage is not one of its
    /// columns. Cross-tenant reads land here too and become a 404.
    NotOnThisBoard,
    /// A neighbouring card named in the request is no longer in the target
    /// column — somebody else moved it while this drag was in flight.
    StaleAnchor,
}

// ---------------------------------------------------------------------------
// The automatic mover
// ---------------------------------------------------------------------------

/// Records that an invitation reached `status`, moving its card if the board
/// says so.
///
/// Two properties this must keep, because two of its three call sites are
/// inside the transaction that commits a participant's own work:
///
///   * **It cannot fail their request.** Every predicate below may legitimately
///     match zero rows — the form has no project, the status maps to no column,
///     the card was never created. All of those are no-ops, which is why this
///     is one `execute` and never a `fetch_one`.
///   * **It is idempotent.** `exchange` upserts and `allow_edit_after_submit`
///     lets `submit` run again, so a transition is written only when the column
///     actually changed. That predicate is also what satisfies the
///     `from_stage_id IS DISTINCT FROM to_stage_id` CHECK.
///
/// A pinned card (`auto_tracked = false`) keeps its column and its
/// `entered_stage_at`; only `lifecycle_status` follows the participant, so the
/// card still shows the right badge in whatever column a human put it.
pub async fn sync_lifecycle(
    tx: &mut Transaction<'_, Postgres>,
    invitation_id: Uuid,
    status: LifecycleStatus,
) -> sqlx::Result<()> {
    sqlx::query!(
        r#"WITH tgt AS (
               SELECT c.id,
                      c.project_id,
                      c.clerk_org_id,
                      c.invitation_id,
                      c.stage_id AS from_stage,
                      -- A pinned card stays where the human put it.
                      CASE WHEN c.auto_tracked THEN m.stage_id ELSE c.stage_id END
                        AS to_stage
               FROM project_cards c
               LEFT JOIN project_stage_statuses m
                 ON m.project_id = c.project_id AND m.status = $2
               WHERE c.invitation_id = $1
           ),
           moved AS (
               UPDATE project_cards c
                  SET lifecycle_status = $2,
                      stage_id         = t.to_stage,
                      entered_stage_at = CASE
                          WHEN c.stage_id IS DISTINCT FROM t.to_stage THEN now()
                          ELSE c.entered_stage_at END,
                      -- Appended to the foot of its new column. Read from the
                      -- pre-statement snapshot, which is exact here because
                      -- this only ever moves one card.
                      position = CASE
                          WHEN c.stage_id IS DISTINCT FROM t.to_stage THEN
                              coalesce((SELECT least(2100000000::bigint,
                                                   max(p.position) + $3)
                                        FROM project_cards p
                                        WHERE p.stage_id = t.to_stage), 0)::int
                          ELSE c.position END
                 FROM tgt t
                WHERE c.id = t.id
               RETURNING c.id, c.project_id, c.clerk_org_id, c.invitation_id,
                         t.from_stage, t.to_stage
           )
           INSERT INTO card_transitions
               (card_id, project_id, clerk_org_id, invitation_id,
                from_stage_id, to_stage_id)
           SELECT id, project_id, clerk_org_id, invitation_id, from_stage, to_stage
           FROM moved
           WHERE from_stage IS DISTINCT FROM to_stage"#,
        invitation_id,
        status.as_str(),
        POSITION_STRIDE,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Puts a freshly invited address on the board, if its form feeds one.
///
/// Revoke-then-reinvite mints a *new* invitation rather than reusing the old
/// one, so an existing card is **repointed** at it instead of a second card
/// appearing — the "revoked by mistake" case, where the stage, the notes and
/// the history should all survive. A card that already reached `submitted` is
/// deliberately left alone: that person's answers hang off their old
/// invitation, and dragging the card back to `invited` would strand them and
/// write a backwards edge into the funnel. They get a second card, which is a
/// fair description of a second attempt.
///
/// Like [`sync_lifecycle`], every statement here may match zero rows — a form
/// with no board is a no-op, not an error — because this runs inside the
/// transaction that creates the invitation.
pub async fn create_for_invitation(
    tx: &mut Transaction<'_, Postgres>,
    org: &OrgId,
    form_id: Uuid,
    invitation_id: Uuid,
    email: &str,
) -> sqlx::Result<()> {
    let repointed = sqlx::query_scalar!(
        r#"UPDATE project_cards c
           SET invitation_id = $3
           WHERE c.clerk_org_id = $1 AND c.form_id = $2 AND c.email = $4
             AND c.lifecycle_status <> 'submitted'
             AND c.invitation_id <> $3
           RETURNING c.id"#,
        org.as_str(),
        form_id,
        invitation_id,
        email,
    )
    .fetch_optional(&mut **tx)
    .await?;

    if repointed.is_some() {
        // Back to the start of the board: the new invitation carries a new,
        // empty submission, so whatever progress the card recorded is gone.
        return sync_lifecycle(tx, invitation_id, LifecycleStatus::Invited).await;
    }

    sqlx::query!(
        r#"WITH created AS (
               INSERT INTO project_cards
                   (project_id, clerk_org_id, form_id, invitation_id, email,
                    lifecycle_status, stage_id, position)
               SELECT f.project_id, $1, $2, $3, $4, 'invited', m.stage_id,
                      coalesce((SELECT least(2100000000::bigint,
                                             max(p.position) + $5)
                                FROM project_cards p
                                WHERE p.stage_id = m.stage_id), 0)::int
               FROM forms f
               LEFT JOIN project_stage_statuses m
                 ON m.project_id = f.project_id AND m.status = 'invited'
               WHERE f.id = $2 AND f.clerk_org_id = $1 AND f.project_id IS NOT NULL
               ON CONFLICT DO NOTHING
               RETURNING id, project_id, clerk_org_id, invitation_id, stage_id
           )
           INSERT INTO card_transitions
               (card_id, project_id, clerk_org_id, invitation_id,
                from_stage_id, to_stage_id)
           SELECT id, project_id, clerk_org_id, invitation_id, NULL, stage_id
           FROM created
           -- Nothing to record when `invited` maps to no column: the card
           -- exists but has not arrived on the board yet.
           WHERE stage_id IS NOT NULL"#,
        org.as_str(),
        form_id,
        invitation_id,
        email,
        POSITION_STRIDE,
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Re-places every auto-tracked card on a board against the current status
/// mapping.
///
/// This is what makes the owner's three configurations a single statement:
/// hiding a status parks its cards off the board, un-hiding brings them back,
/// and combining two statuses collects both cohorts into one column. Pinned
/// cards are untouched, and every move is logged as a system transition.
pub async fn resync_project(
    tx: &mut Transaction<'_, Postgres>,
    org: &OrgId,
    project_id: Uuid,
) -> sqlx::Result<u64> {
    let done = sqlx::query!(
        r#"WITH tgt AS (
               SELECT c.id, c.invitation_id,
                      c.stage_id     AS from_stage,
                      m.stage_id     AS to_stage
               FROM project_cards c
               LEFT JOIN project_stage_statuses m
                 ON m.project_id = c.project_id AND m.status = c.lifecycle_status
               WHERE c.clerk_org_id = $1
                 AND c.project_id   = $2
                 AND c.auto_tracked
                 AND c.stage_id IS DISTINCT FROM m.stage_id
           ),
           placed AS (
               SELECT t.*,
                      least(2100000000::bigint,
                            coalesce((SELECT max(p.position)
                                      FROM project_cards p
                                      WHERE p.stage_id = t.to_stage), 0)
                              + $3 * row_number() OVER (
                                  PARTITION BY t.to_stage ORDER BY t.id
                                ))::int AS new_position
               FROM tgt t
           ),
           moved AS (
               UPDATE project_cards c
                  SET stage_id         = p.to_stage,
                      entered_stage_at = now(),
                      position         = p.new_position
                 FROM placed p
                WHERE c.id = p.id
               RETURNING c.id, c.invitation_id, p.from_stage, p.to_stage
           )
           INSERT INTO card_transitions
               (card_id, project_id, clerk_org_id, invitation_id,
                from_stage_id, to_stage_id)
           SELECT id, $2, $1, invitation_id, from_stage, to_stage
           FROM moved"#,
        org.as_str(),
        project_id,
        i64::from(POSITION_STRIDE),
    )
    .execute(&mut **tx)
    .await?;

    Ok(done.rows_affected())
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

pub async fn board(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    form_id: Option<Uuid>,
) -> sqlx::Result<Vec<Card>> {
    sqlx::query_as!(
        Card,
        r#"SELECT c.id, c.form_id, f.title AS form_title, c.invitation_id, c.email,
                  c.lifecycle_status, c.stage_id, c.auto_tracked, c.position,
                  c.priority, c.entered_stage_at, c.created_at,
                  i.status AS invitation_status,
                  s.id     AS "submission_id?",
                  s.submitted_at,
                  (SELECT count(*) FROM card_notes n WHERE n.card_id = c.id)
                    AS "notes!",
                  coalesce(
                    (SELECT array_agg(cl.label_id ORDER BY cl.created_at)
                     FROM card_labels cl WHERE cl.card_id = c.id),
                    '{}'
                  ) AS "label_ids!"
           FROM project_cards c
           JOIN forms f       ON f.id = c.form_id
           JOIN invitations i ON i.id = c.invitation_id
           LEFT JOIN submissions s ON s.invitation_id = c.invitation_id
           WHERE c.clerk_org_id = $1
             AND c.project_id   = $2
             AND ($3::uuid IS NULL OR c.form_id = $3)
           ORDER BY c.position, c.created_at, c.id"#,
        org.as_str(),
        project_id,
        form_id,
    )
    .fetch_all(db)
    .await
}

pub async fn get(db: &PgPool, org: &OrgId, card_id: Uuid) -> sqlx::Result<Option<Card>> {
    sqlx::query_as!(
        Card,
        r#"SELECT c.id, c.form_id, f.title AS form_title, c.invitation_id, c.email,
                  c.lifecycle_status, c.stage_id, c.auto_tracked, c.position,
                  c.priority, c.entered_stage_at, c.created_at,
                  i.status AS invitation_status,
                  s.id     AS "submission_id?",
                  s.submitted_at,
                  (SELECT count(*) FROM card_notes n WHERE n.card_id = c.id)
                    AS "notes!",
                  coalesce(
                    (SELECT array_agg(cl.label_id ORDER BY cl.created_at)
                     FROM card_labels cl WHERE cl.card_id = c.id),
                    '{}'
                  ) AS "label_ids!"
           FROM project_cards c
           JOIN forms f       ON f.id = c.form_id
           JOIN invitations i ON i.id = c.invitation_id
           LEFT JOIN submissions s ON s.invitation_id = c.invitation_id
           WHERE c.clerk_org_id = $1 AND c.id = $2"#,
        org.as_str(),
        card_id,
    )
    .fetch_optional(db)
    .await
}

pub async fn transitions(db: &PgPool, org: &OrgId, card_id: Uuid) -> sqlx::Result<Vec<Transition>> {
    sqlx::query_as!(
        Transition,
        r#"SELECT id, from_stage_id, to_stage_id, moved_by_clerk_user_id, occurred_at
           FROM card_transitions
           WHERE clerk_org_id = $1 AND card_id = $2
           ORDER BY occurred_at, id"#,
        org.as_str(),
        card_id,
    )
    .fetch_all(db)
    .await
}

pub async fn notes(db: &PgPool, org: &OrgId, card_id: Uuid) -> sqlx::Result<Vec<Note>> {
    sqlx::query_as!(
        Note,
        r#"SELECT id, author_clerk_user_id, body, created_at, updated_at
           FROM card_notes
           WHERE clerk_org_id = $1 AND card_id = $2
           ORDER BY created_at, id"#,
        org.as_str(),
        card_id,
    )
    .fetch_all(db)
    .await
}

// ---------------------------------------------------------------------------
// The manual mover
// ---------------------------------------------------------------------------

/// Drops a card into `stage_id`, between the two cards the client names.
///
/// The client sends neighbours, never a position: a raw integer from a browser
/// is a stale guess at best, and lets one client scribble over an ordering it
/// never saw.
///
/// Moving to a *different* column pins the card (`auto_tracked = false`) so
/// lifecycle events stop moving it. Reordering *within* a column deliberately
/// does not — otherwise tidying the Invited column would quietly unpin the
/// whole cohort from automatic tracking.
pub async fn move_to(
    db: &PgPool,
    org: &OrgId,
    project_id: Uuid,
    card_id: Uuid,
    target: Drop,
    user: &ClerkUserId,
) -> sqlx::Result<MoveOutcome> {
    let Drop {
        stage_id,
        before,
        after,
    } = target;
    let mut tx = db.begin().await?;

    // Lock the target stage row, not its cards. One row lock serializes every
    // drop into this column, which is what makes the midpoint read below and
    // the renumber path atomic. Locking the cards instead would mean taking
    // thousands of row locks on the Invited column -- unbounded, because a card
    // exists per invitation -- on every single drag.
    let stage = sqlx::query_scalar!(
        r#"SELECT s.id FROM project_stages s
           WHERE s.clerk_org_id = $1 AND s.project_id = $2 AND s.id = $3
             AND s.archived_at IS NULL
           FOR UPDATE"#,
        org.as_str(),
        project_id,
        stage_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    if stage.is_none() {
        return Ok(MoveOutcome::NotOnThisBoard);
    }

    let card = sqlx::query!(
        r#"SELECT id, stage_id, invitation_id FROM project_cards
           WHERE clerk_org_id = $1 AND project_id = $2 AND id = $3"#,
        org.as_str(),
        project_id,
        card_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(card) = card else {
        return Ok(MoveOutcome::NotOnThisBoard);
    };

    let position = {
        let (low, high) = match anchor_positions(&mut tx, stage_id, card_id, before, after).await? {
            Anchors::Stale => return Ok(MoveOutcome::StaleAnchor),
            Anchors::Found { before, after } => (before, after),
        };

        match pipeline::position_between(low, high) {
            Ok(position) => position,
            // The column has run out of room between these two. Rewrite it
            // under the lock we already hold and ask again -- the anchors still
            // exist, they have just been respaced.
            Err(Renumber) => {
                renumber(&mut tx, stage_id).await?;
                match anchor_positions(&mut tx, stage_id, card_id, before, after).await? {
                    Anchors::Stale => return Ok(MoveOutcome::StaleAnchor),
                    Anchors::Found { before, after } => {
                        match pipeline::position_between(before, after) {
                            Ok(position) => position,
                            // Unreachable for any column that fits in memory: a
                            // renumber leaves a full stride between neighbours.
                            // Refusing the drop beats panicking on a board so
                            // large the stride collapsed to nothing.
                            Err(Renumber) => return Ok(MoveOutcome::StaleAnchor),
                        }
                    }
                }
            }
        }
    };

    let moved_stage = card.stage_id != Some(stage_id);

    sqlx::query!(
        r#"UPDATE project_cards
           SET stage_id         = $2,
               position         = $3,
               -- Only a move to a different column pins the card.
               auto_tracked     = CASE WHEN $4 THEN false ELSE auto_tracked END,
               entered_stage_at = CASE WHEN $4 THEN now() ELSE entered_stage_at END
           WHERE id = $1"#,
        card_id,
        stage_id,
        position,
        moved_stage,
    )
    .execute(&mut *tx)
    .await?;

    if moved_stage {
        sqlx::query!(
            r#"INSERT INTO card_transitions
                 (card_id, project_id, clerk_org_id, invitation_id,
                  from_stage_id, to_stage_id, moved_by_clerk_user_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)"#,
            card_id,
            project_id,
            org.as_str(),
            card.invitation_id,
            card.stage_id,
            stage_id,
            user.as_str(),
        )
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(match get(db, org, card_id).await? {
        Some(card) => MoveOutcome::Moved(Box::new(card)),
        None => MoveOutcome::NotOnThisBoard,
    })
}

enum Anchors {
    Found {
        before: Option<i32>,
        after: Option<i32>,
    },
    Stale,
}

/// Both neighbours' positions, insisting each is still in the target column.
///
/// A neighbour that has moved out means the board changed under the pointer, so
/// the drop is refused rather than computed against a position that no longer
/// means anything. The card being moved is excluded from its own anchors, so
/// dragging within a column does not measure against itself.
async fn anchor_positions(
    tx: &mut Transaction<'_, Postgres>,
    stage_id: Uuid,
    card_id: Uuid,
    before: Option<Uuid>,
    after: Option<Uuid>,
) -> sqlx::Result<Anchors> {
    for anchor in [before, after] {
        let Some(anchor) = anchor else { continue };
        if anchor == card_id {
            return Ok(Anchors::Stale);
        }
    }

    let mut positions = [None, None];
    for (slot, anchor) in [before, after].into_iter().enumerate() {
        let Some(anchor) = anchor else { continue };
        let found = sqlx::query_scalar!(
            "SELECT position FROM project_cards WHERE id = $1 AND stage_id = $2",
            anchor,
            stage_id,
        )
        .fetch_optional(&mut **tx)
        .await?;

        match found {
            Some(position) => positions[slot] = Some(position),
            None => return Ok(Anchors::Stale),
        }
    }

    Ok(Anchors::Found {
        before: positions[0],
        after: positions[1],
    })
}

/// Respaces a column back to a full stride between neighbours.
///
/// Only reached when a run of drops between the same two cards has exhausted
/// the gap. Safe to do in place because the caller holds the stage row lock.
async fn renumber(tx: &mut Transaction<'_, Postgres>, stage_id: Uuid) -> sqlx::Result<()> {
    sqlx::query!(
        r#"UPDATE project_cards c
           SET position = t.new_position
           FROM (
               SELECT id,
                      ((row_number() OVER (ORDER BY position, created_at, id) - 1)
                       -- Shrink the stride rather than overflow int4: a column
                       -- of more than ~32k cards cannot take a full stride
                       -- between every pair, and the Invited column is
                       -- unbounded by construction.
                       * greatest(2::bigint,
                                  least($2, 2100000000 / greatest(count(*) OVER (), 1))))::int
                        AS new_position
               FROM project_cards
               WHERE stage_id = $1
           ) t
           WHERE c.id = t.id"#,
        stage_id,
        i64::from(POSITION_STRIDE),
    )
    .execute(&mut **tx)
    .await?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Card edits
// ---------------------------------------------------------------------------

pub async fn set_priority(
    db: &PgPool,
    org: &OrgId,
    card_id: Uuid,
    priority: pipeline::Priority,
) -> sqlx::Result<bool> {
    let done = sqlx::query!(
        "UPDATE project_cards SET priority = $3 WHERE clerk_org_id = $1 AND id = $2",
        org.as_str(),
        card_id,
        priority.as_str(),
    )
    .execute(db)
    .await?;

    Ok(done.rows_affected() == 1)
}

/// Replaces a card's labels wholesale.
///
/// The composite FK on `card_labels` rejects a label from another board, so a
/// caller cannot paste one project's label onto another's card even by naming
/// a real id.
pub async fn set_labels(
    db: &PgPool,
    org: &OrgId,
    card_id: Uuid,
    label_ids: &[Uuid],
) -> sqlx::Result<Option<()>> {
    let mut tx = db.begin().await?;

    let card = sqlx::query!(
        "SELECT project_id FROM project_cards WHERE clerk_org_id = $1 AND id = $2",
        org.as_str(),
        card_id,
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(card) = card else {
        return Ok(None);
    };

    sqlx::query!("DELETE FROM card_labels WHERE card_id = $1", card_id)
        .execute(&mut *tx)
        .await?;

    if !label_ids.is_empty() {
        sqlx::query!(
            r#"INSERT INTO card_labels (card_id, label_id, project_id, clerk_org_id)
               SELECT $1, l.id, $2, $3
               FROM unnest($4::uuid[]) AS requested(id)
               JOIN project_labels l ON l.id = requested.id AND l.project_id = $2"#,
            card_id,
            card.project_id,
            org.as_str(),
            label_ids,
        )
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(Some(()))
}

/// Hands a card back to automatic tracking and re-places it immediately.
///
/// Without the re-place the card would sit in whatever column a human left it
/// in until the participant's *next* lifecycle event, which for someone who has
/// already submitted is never.
pub async fn set_auto_tracked(
    db: &PgPool,
    org: &OrgId,
    card_id: Uuid,
    auto_tracked: bool,
) -> sqlx::Result<Option<()>> {
    let mut tx = db.begin().await?;

    let card = sqlx::query!(
        r#"UPDATE project_cards SET auto_tracked = $3
           WHERE clerk_org_id = $1 AND id = $2
           RETURNING project_id"#,
        org.as_str(),
        card_id,
        auto_tracked,
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(card) = card else {
        return Ok(None);
    };

    if auto_tracked {
        resync_project(&mut tx, org, card.project_id).await?;
    }

    tx.commit().await?;
    Ok(Some(()))
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

pub async fn add_note(
    db: &PgPool,
    org: &OrgId,
    card_id: Uuid,
    author: &ClerkUserId,
    body: &str,
) -> sqlx::Result<Option<Note>> {
    sqlx::query_as!(
        Note,
        r#"INSERT INTO card_notes (card_id, clerk_org_id, author_clerk_user_id, body)
           SELECT c.id, c.clerk_org_id, $3, $4
           FROM project_cards c
           WHERE c.clerk_org_id = $1 AND c.id = $2
           RETURNING id, author_clerk_user_id, body, created_at, updated_at"#,
        org.as_str(),
        card_id,
        author.as_str(),
        body,
    )
    .fetch_optional(db)
    .await
}

pub async fn delete_note(
    db: &PgPool,
    org: &OrgId,
    card_id: Uuid,
    note_id: Uuid,
) -> sqlx::Result<bool> {
    let done = sqlx::query!(
        "DELETE FROM card_notes WHERE clerk_org_id = $1 AND card_id = $2 AND id = $3",
        org.as_str(),
        card_id,
        note_id,
    )
    .execute(db)
    .await?;

    Ok(done.rows_affected() == 1)
}
