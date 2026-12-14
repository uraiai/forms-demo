// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The one background loop in this service.
//!
//! Everything else ob-service does happens inside the request that asked for
//! it. Pushing a document to Urai cannot: a participant's upload must not wait
//! on a third party's round-trip, and must not fail because that third party is
//! down. So handlers write a job (`repo::knowledge`) and this drains it.
//!
//! **One worker, and it processes serially.** That is not a limitation to work
//! around, it is what makes the ordering rules hold without any locking: a
//! collection is created once because only one job at a time can create it, and
//! the delete of an attachment cannot overtake the upload that produced its
//! document. The claim already uses `SKIP LOCKED` and the collection write is
//! already guarded, so a second worker is a configuration change rather than a
//! correctness one -- but nothing needs one at this volume.
//!
//! Nothing here is on a request path, so nothing here returns an error to
//! anybody. A job either succeeds, is retried, or gives up and records why on
//! the row it was about -- where the person looking at that response can see
//! it, rather than in a queue nobody reads.

use std::time::Duration;

use uuid::Uuid;

use crate::domain::knowledge as doc;
use crate::repo::knowledge as jobs;
use crate::state::AppState;
use crate::urai::{self, Knowledge};

/// How long a claimed job stays claimed. A worker that dies mid-job leaves a
/// row that becomes due again by itself.
const LEASE_SECS: i64 = 300;
/// How long to wait when the queue is empty. Nothing here is interactive.
const IDLE: Duration = Duration::from_secs(5);
/// Attempts before a push gives up. Six at a doubling backoff spans about an
/// hour, which covers a deploy or a short outage and not much more.
const MAX_PUSH_ATTEMPTS: i32 = 6;
/// Polling has its own budget because it is waiting rather than retrying:
/// indexing takes tens of seconds, and a large scanned PDF takes longer.
const MAX_POLL_ATTEMPTS: i32 = 20;
const POLL_EVERY_SECS: i64 = 30;

/// Starts the loop, if there is a Urai key to run it against.
pub fn spawn(state: AppState) {
    let Some(urai) = state.urai.clone() else {
        tracing::info!("URAI_API_KEY is not set; responses will not be indexed");
        return;
    };

    tokio::spawn(async move {
        loop {
            match jobs::claim_next(&state.db, LEASE_SECS).await {
                // Straight back round: a batch drains at its own pace rather
                // than one job per idle interval.
                Ok(Some(job)) => run(&state, &urai, job).await,
                Ok(None) => tokio::time::sleep(IDLE).await,
                Err(e) => {
                    tracing::error!(error = ?e, "could not read the knowledge queue");
                    tokio::time::sleep(IDLE).await;
                }
            }
        }
    });
}

async fn run(state: &AppState, urai: &Knowledge, job: jobs::Job) {
    let outcome = match job.kind.as_str() {
        "upload_file" => upload_file(state, urai, &job).await,
        "put_answers" => put_answers(state, urai, &job).await,
        "poll_document" => poll_document(state, urai, &job).await,
        "delete_document" => match job.urai_id {
            Some(id) => urai.delete_document(id).await.map(|_| Outcome::Done),
            None => Ok(Outcome::Done),
        },
        "delete_collection" => match job.urai_id {
            Some(id) => urai
                .delete_collection(&id.to_string())
                .await
                .map(|_| Outcome::Done),
            None => Ok(Outcome::Done),
        },
        other => {
            tracing::error!(kind = other, "unknown knowledge job");
            Ok(Outcome::Done)
        }
    };

    match outcome {
        Ok(Outcome::Done) => finish(state, job.id).await,
        Ok(Outcome::Again) => defer(state, &job, POLL_EVERY_SECS, "still indexing").await,
        Err(e) => {
            let budget = if job.kind == "poll_document" {
                MAX_POLL_ATTEMPTS
            } else {
                MAX_PUSH_ATTEMPTS
            };

            if e.is_retryable() && job.attempts < budget {
                // 30s, 60s, 120s… A doubling backoff on the attempt we just
                // spent, so the first retry is soon and the last is not.
                let secs = POLL_EVERY_SECS << (job.attempts.clamp(0, 6) - 1).max(0);
                defer(state, &job, secs, &e.to_string()).await;
            } else {
                tracing::warn!(kind = %job.kind, error = %e, "giving up on a knowledge job");
                record_failure(state, &job, &e).await;
                finish(state, job.id).await;
            }
        }
    }
}

enum Outcome {
    /// The job is finished with.
    Done,
    /// Not an error, but not finished either -- a document still indexing.
    Again,
}

type Result = std::result::Result<Outcome, urai::Error>;

// ---------------------------------------------------------------------------

async fn upload_file(state: &AppState, urai: &Knowledge, job: &jobs::Job) -> Result {
    let (Some(attachment_id), Some(_)) = (job.attachment_id, job.submission_id) else {
        return Ok(Outcome::Done);
    };

    // Gone since the job was written. That is the ordinary outcome of somebody
    // attaching a file and removing it again before the worker got to it: no
    // document was ever created, so there is nothing to undo.
    let Ok(Some(attachment)) = jobs::attachment_for_job(&state.db, attachment_id).await else {
        return Ok(Outcome::Done);
    };

    let Some(collection) = ensure_collection(state, urai, attachment.submission_id).await? else {
        return Ok(Outcome::Done);
    };

    let bytes = match read_object(state, &attachment.storage_key).await {
        Some(bytes) => bytes,
        None => {
            // The row says there are bytes and the store disagrees. Retrying
            // cannot fix that, and it is not Urai's fault, so it is recorded
            // and dropped rather than looping.
            let _ = jobs::mark_attachment(
                &state.db,
                attachment_id,
                "failed",
                None,
                Some("the stored object could not be read"),
            )
            .await;
            return Ok(Outcome::Done);
        }
    };

    let document = urai
        .put_file(
            collection,
            &doc::folder(attachment.submission_id),
            &attachment.filename,
            &attachment.content_type,
            bytes,
            &doc::tags(
                &attachment.clerk_org_id,
                attachment.form_id,
                attachment.submission_id,
                Some(&attachment.field_id),
            ),
        )
        .await?;

    // Pushed, not searchable: Urai answers `202` with a `pending` document and
    // indexes it afterwards. The poll is what turns this into `ready`, or into
    // a `failed` a reviewer can see -- an unreadable scan is exactly the case
    // that would otherwise be silent.
    let _ =
        jobs::mark_attachment(&state.db, attachment_id, "pending", Some(document.id), None).await;
    let _ = jobs::enqueue(
        &state.db,
        "poll_document",
        Some(attachment.submission_id),
        Some(attachment_id),
        Some(document.id),
    )
    .await;

    Ok(Outcome::Done)
}

async fn put_answers(state: &AppState, urai: &Knowledge, job: &jobs::Job) -> Result {
    let Some(submission_id) = job.submission_id else {
        return Ok(Outcome::Done);
    };
    let Ok(Some(input)) = jobs::answers_input(&state.db, submission_id).await else {
        return Ok(Outcome::Done);
    };
    let Some(context) = context(state, submission_id).await else {
        return Ok(Outcome::Done);
    };
    let Some(collection) = ensure_collection(state, urai, submission_id).await? else {
        return Ok(Outcome::Done);
    };

    let Ok(markdown) = render(state, submission_id, &context, &input).await else {
        return Ok(Outcome::Done);
    };

    // Urai never treats text as a duplicate, so the old document has to go
    // first or the collection accumulates every draft of the same answers.
    // Enqueued rather than awaited: losing the delete costs a stale document,
    // and failing here would cost the new one.
    if let Some(previous) = input.previous_document_id {
        let _ = jobs::enqueue(&state.db, "delete_document", None, None, Some(previous)).await;
        let _ = jobs::set_answers_document(&state.db, submission_id, None).await;
    }

    let document = urai
        .put_text(
            collection,
            &doc::folder(submission_id),
            &format!("Response — {}", context.email),
            &markdown,
            &doc::tags(&context.clerk_org_id, context.form_id, submission_id, None),
        )
        .await?;

    let _ = jobs::set_answers_document(&state.db, submission_id, Some(document.id)).await;
    Ok(Outcome::Done)
}

async fn poll_document(state: &AppState, urai: &Knowledge, job: &jobs::Job) -> Result {
    let (Some(attachment_id), Some(document_id)) = (job.attachment_id, job.urai_id) else {
        return Ok(Outcome::Done);
    };

    // Deleted on the Urai side, or the attachment is gone here. Either way
    // there is nothing left to watch.
    let Some(document) = urai.document(document_id).await? else {
        return Ok(Outcome::Done);
    };

    match document.status.as_str() {
        "ready" => {
            let _ =
                jobs::mark_attachment(&state.db, attachment_id, "ready", Some(document_id), None)
                    .await;
            Ok(Outcome::Done)
        }
        "failed" => {
            let reason = document
                .error
                .as_deref()
                .unwrap_or("urai could not read it");
            let _ = jobs::mark_attachment(
                &state.db,
                attachment_id,
                "failed",
                Some(document_id),
                Some(reason),
            )
            .await;
            Ok(Outcome::Done)
        }
        // pending or processing.
        _ => Ok(Outcome::Again),
    }
}

/// Builds the Markdown for one response.
///
/// Everything that decides what it *says* is in `domain::knowledge`, which is
/// pure and tested; this only gathers the rows -- that version's fields, the
/// answers as stored, the set logic never asked for, and the filenames a file
/// answer resolves to.
async fn render(
    state: &AppState,
    submission_id: Uuid,
    context: &jobs::SubmissionContext,
    input: &jobs::AnswersInput,
) -> std::result::Result<String, ()> {
    let fields = jobs::version_fields(&state.db, input.form_version_id)
        .await
        .map_err(|_| ())?;

    let answers: crate::domain::answer::AnswerMap =
        serde_json::from_value(input.answers.clone()).map_err(|_| ())?;

    let files = crate::repo::attachments::list_for_submission(&state.db, submission_id)
        .await
        .map_err(|_| ())?
        .into_iter()
        .map(|a| (a.id, a.filename))
        .collect();

    let hidden = input.hidden_fields.iter().cloned().collect();

    Ok(doc::render(&doc::ResponseDoc {
        form_title: &context.form_title,
        email: &context.email,
        version: input.version,
        submitted_at: input.submitted_at,
        fields: &fields,
        answers: &answers,
        hidden: &hidden,
        files: &files,
    }))
}

// ---------------------------------------------------------------------------

/// The submission's collection, creating it if this is the first document.
///
/// `None` means the submission is gone, which every caller treats as "nothing
/// left to do" rather than as a failure.
async fn ensure_collection(
    state: &AppState,
    urai: &Knowledge,
    submission_id: Uuid,
) -> std::result::Result<Option<Uuid>, urai::Error> {
    let Some(context) = context(state, submission_id).await else {
        return Ok(None);
    };
    // The *form's* collection. Every response to it is a folder inside this
    // one, so the second response to a form finds it already made and the
    // hundredth costs nothing.
    if let Some(existing) = context.collection_id {
        return Ok(Some(existing));
    }

    let name = doc::collection_name(&context.form_title, context.form_id);
    let description = doc::collection_description(&context.clerk_org_id, context.form_id);

    let created = match urai.create_collection(&name, &description).await {
        Ok(collection) => collection,
        // A collection by that name exists but the form does not know its id --
        // a crash between creating one and recording it. The name is derived
        // from the form, so the one that is there is ours.
        Err(e) if e.code() == "collection_exists" => {
            match urai.collection(&slug_of(&name)).await? {
                Some(collection) => collection,
                None => return Err(e),
            }
        }
        Err(e) => return Err(e),
    };

    let Ok(winner) = jobs::claim_collection(&state.db, context.form_id, created.id).await else {
        return Ok(None);
    };

    // Somebody else's id won the guard, so the one just created is unreferenced
    // and would sit in the organization for ever.
    if winner != created.id {
        let _ = jobs::enqueue(&state.db, "delete_collection", None, None, Some(created.id)).await;
    }

    Ok(Some(winner))
}

/// Urai's own slug rule, as far as we depend on it: lowercase, and everything
/// that is not a letter or a digit becomes a hyphen.
///
/// Only ever used to find a collection we just failed to create, so being
/// wrong costs one retry rather than a wrong collection -- a slug that does not
/// resolve is `None`, never somebody else's bucket.
fn slug_of(name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            slug.extend(c.to_lowercase());
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.trim_matches('-').to_string()
}

async fn context(state: &AppState, submission_id: Uuid) -> Option<jobs::SubmissionContext> {
    jobs::submission_context(&state.db, submission_id)
        .await
        .ok()
        .flatten()
}

async fn read_object(state: &AppState, key: &str) -> Option<Vec<u8>> {
    let result = state.storage.get(key).await.ok()?;
    result.bytes().await.ok().map(|b| b.to_vec())
}

async fn finish(state: &AppState, job_id: Uuid) {
    if let Err(e) = jobs::done(&state.db, job_id).await {
        // The lease will expire and the job will run again. That is safe for
        // every kind here: a file push de-duplicates on its bytes, a delete is
        // 404-tolerant, and a poll only reads.
        tracing::error!(error = ?e, "could not clear a finished knowledge job");
    }
}

async fn defer(state: &AppState, job: &jobs::Job, secs: i64, why: &str) {
    if let Err(e) = jobs::retry_after(&state.db, job.id, secs, why).await {
        tracing::error!(error = ?e, "could not reschedule a knowledge job");
    }
}

/// Records a give-up where somebody will see it. Only an attachment has
/// somewhere to put this; the other kinds leave it in the log.
async fn record_failure(state: &AppState, job: &jobs::Job, e: &urai::Error) {
    if job.kind != "upload_file" {
        return;
    }
    let Some(attachment_id) = job.attachment_id else {
        return;
    };

    let _ = jobs::mark_attachment(&state.db, attachment_id, "failed", None, Some(e.code())).await;
}

#[cfg(test)]
mod tests {
    use super::slug_of;

    #[test]
    fn slugs_a_collection_name_the_way_urai_does() {
        assert_eq!(
            slug_of("Contractor intake — ada@example.com (3f2a7c19)"),
            "contractor-intake-ada-example-com-3f2a7c19"
        );
    }

    #[test]
    fn collapses_runs_and_trims_the_ends() {
        assert_eq!(slug_of("  A   B  "), "a-b");
        assert_eq!(slug_of("***"), "");
    }
}
