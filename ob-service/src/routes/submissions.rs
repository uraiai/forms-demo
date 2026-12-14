// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! `/api/forms/{id}/submissions` and friends -- the team-side read of what
//! participants answered.
//!
//! Every handler starts with a scoped `forms::get`, so a form in another org
//! 404s before any submission query runs and the response leaks nothing about
//! whether the id exists.

use std::collections::BTreeMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::header::{CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::response::{IntoResponse, Response};
use serde_json::json;
use uuid::Uuid;

use crate::auth::capabilities::{Allow, caps};
use crate::auth::extract::OrgCtx;
use crate::auth::participant_agent;
use crate::domain::answer::AnswerMap;
use crate::domain::responses::{self, Column, VersionField};
use crate::error::AppError;
use crate::repo::attachments::{self, Attachment};
use crate::repo::forms;
use crate::repo::knowledge;
use crate::repo::submissions::{self, SubmissionRow};
use crate::state::AppState;

/// A table page. 200 rows is well past what a person reads at once and far
/// short of what the assembly below would struggle with.
const DEFAULT_LIMIT: i64 = 200;
const MAX_LIMIT: i64 = 1000;

#[derive(serde::Deserialize)]
pub struct ListQuery {
    /// `submitted` or `in_progress`; anything else is ignored rather than
    /// erroring, since it can only come from a hand-edited URL.
    status: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

/// One submission, with its answers already resolved to the [`Answer`] shape the
/// participant side uses -- so the frontend renders a stored answer with the
/// same types it renders a live one.
#[derive(serde::Serialize)]
struct SubmissionOut {
    id: Uuid,
    email: String,
    status: String,
    invitation_status: String,
    form_version_id: Uuid,
    version: i32,
    first_opened_at: Option<chrono::DateTime<chrono::Utc>>,
    last_saved_at: Option<chrono::DateTime<chrono::Utc>>,
    submitted_at: Option<chrono::DateTime<chrono::Utc>>,
    /// How many questions carry an answer, and how many this respondent was
    /// actually asked. A skip is an absence, so these cannot be derived from
    /// `answers` alone -- and with conditional logic `questions` is smaller
    /// than the version's field count.
    answered: usize,
    questions: usize,
    /// Questions their version contained but logic did not ask them. Lets the
    /// table say "3 of 10 (30 not applicable)" rather than implying they
    /// abandoned the rest.
    not_applicable: usize,
    answers: AnswerMap,
}

/// The responses table: the column set, then a page of rows.
pub async fn list(
    State(state): State<AppState>,
    ctx: Allow<caps::ResponseRead>,
    Path(form_id): Path<Uuid>,
    Query(q): Query<ListQuery>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let status = match q.status.as_deref() {
        Some(s @ ("submitted" | "in_progress")) => Some(s),
        _ => None,
    };
    let limit = q.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let offset = q.offset.unwrap_or(0).max(0);

    let (fields, rows, counts) = tokio::try_join!(
        submissions::version_fields(&state.db, &ctx.org, form_id),
        submissions::list(
            &state.db,
            &ctx.org,
            form_id,
            status,
            Some(limit),
            Some(offset)
        ),
        submissions::status_counts(&state.db, &ctx.org, form_id),
    )?;

    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let files = attachments::for_submissions(&state.db, &ctx.org, form_id, &ids).await?;
    let out = resolve(&state, &ctx, form_id, &fields, rows).await?;

    Ok(Json(json!({
        "form": form,
        "columns": responses::build_columns(&fields),
        "counts": counts,
        // A file answer stores attachment ids; the table shows names.
        "attachments": files,
        // Echoed back rather than assumed by the client, so the pager cannot
        // drift from the limit this handler actually applied.
        "page": { "limit": limit, "offset": offset },
        "submissions": out,
    })))
}

/// One submission, rendered against **its own** version rather than the newest
/// one: the point of this view is to show exactly what that person was asked.
pub async fn get(
    State(state): State<AppState>,
    ctx: Allow<caps::ResponseRead>,
    Path((form_id, submission_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let row = submissions::get(&state.db, &ctx.org, form_id, submission_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let fields = submissions::version_fields(&state.db, &ctx.org, form_id).await?;
    let files = attachments::for_submissions(&state.db, &ctx.org, form_id, &[row.id]).await?;
    let version_id = row.form_version_id;
    let mut out = resolve(&state, &ctx, form_id, &fields, vec![row]).await?;
    let submission = out.pop().ok_or(AppError::NotFound)?;

    // That version's fields, in the order they were presented.
    let mut asked: Vec<&VersionField> = fields
        .iter()
        .filter(|f| f.form_version_id == version_id)
        .collect();
    asked.sort_by_key(|f| (f.section_position, f.field_position));

    // `null` when there is no Urai key, which is what the page keys its chat
    // off: not "nothing indexed yet" but "this deployment does not do this".
    let knowledge = match &state.urai {
        Some(_) => knowledge::for_response(&state.db, &ctx.org, form_id, submission_id).await?,
        None => None,
    };

    // The participant's conversations with their assistant, for the page to
    // show read-only. `null` when there are none, so the page need not ask
    // what an empty list means.
    //
    // `chat_user_id` travels with the ids because the viewer can only open a
    // thread as its owner. It reaches a member who can already read this whole
    // response and nobody else.
    let threads = submissions::threads(&state.db, &ctx.org, submission_id).await?;
    let assistant = (!threads.is_empty()).then(|| {
        json!({
            "chat_user_id": participant_agent::chat_user_id(&state.config, submission_id),
            "threads": threads,
        })
    });

    Ok(Json(json!({
        "form": form,
        "submission": submission,
        "attachments": files,
        "fields": asked.iter().map(field_json).collect::<Vec<_>>(),
        "knowledge": knowledge,
        "assistant": assistant,
    })))
}

/// Distributions, the funnel and per-question drop-off, in one read.
pub async fn analytics(
    State(state): State<AppState>,
    ctx: Allow<caps::ResponseRead>,
    Path(form_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, AppError> {
    let form = forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let (fields, counts, funnel, answered, choices, checkboxes, numeric, dates, drop_off) = tokio::try_join!(
        submissions::version_fields(&state.db, &ctx.org, form_id),
        submissions::status_counts(&state.db, &ctx.org, form_id),
        submissions::funnel(&state.db, &ctx.org, form_id),
        submissions::answered_counts(&state.db, &ctx.org, form_id),
        submissions::choice_counts(&state.db, &ctx.org, form_id),
        submissions::checkbox_counts(&state.db, &ctx.org, form_id),
        submissions::numeric_summaries(&state.db, &ctx.org, form_id),
        submissions::date_ranges(&state.db, &ctx.org, form_id),
        submissions::drop_off(&state.db, &ctx.org, form_id),
    )?;

    // `reached` alongside `answered`: a question most respondents were never
    // asked is not a question they ignored, and the view has to be able to say
    // which of the two it is looking at.
    let answered: BTreeMap<&str, (i64, i64)> = answered
        .iter()
        .map(|(f, a, r)| (f.as_str(), (*a, *r)))
        .collect();
    let drop_off: BTreeMap<&str, (i64, i64)> = drop_off
        .iter()
        .map(|(f, a, r)| (f.as_str(), (*a, *r)))
        .collect();

    let columns = responses::build_columns(&fields);
    let stats: Vec<serde_json::Value> = columns
        .iter()
        .map(|column| {
            let (answered_draft, reached) = drop_off
                .get(column.field_id.as_str())
                .copied()
                .unwrap_or((0, 0));

            json!({
                "field_id": column.field_id,
                "label": column.label,
                "field_type": column.field_type,
                "required": column.required,
                "options": column.options,
                "in_current_version": column.in_current_version,
                "diverged": column.diverged,
                "answered": answered.get(column.field_id.as_str()).map_or(0, |(a, _)| *a),
                "asked": answered.get(column.field_id.as_str()).map_or(0, |(_, r)| *r),
                // Drafts included: this is the measure that is about the people
                // who did not finish.
                "drop_off": { "answered": answered_draft, "reached": reached },
                "distribution": distribution(column, &choices, &checkboxes),
                "numeric": numeric
                    .iter()
                    .find(|(f, _)| *f == column.field_id)
                    .map(|(_, s)| json!(s)),
                "date_range": dates
                    .iter()
                    .find(|(f, ..)| *f == column.field_id)
                    .map(|(_, n, min, max)| json!({ "n": n, "min": min, "max": max })),
            })
        })
        .collect();

    Ok(Json(json!({
        "form": form,
        "counts": counts,
        "funnel": funnel,
        "fields": stats,
    })))
}

/// Every response as a CSV, one row per submission.
///
/// Columns come from the merged column list, so a question a later version
/// dropped still exports rather than silently losing its answers; a cell a
/// respondent's version never contained is simply blank.
pub async fn export_csv(
    State(state): State<AppState>,
    ctx: Allow<caps::ResponseExport>,
    Path(form_id): Path<Uuid>,
    Query(q): Query<ListQuery>,
) -> Result<Response, AppError> {
    let form = forms::get(&state.db, &ctx.org, form_id)
        .await?
        .ok_or(AppError::NotFound)?;

    let status = match q.status.as_deref() {
        Some(s @ ("submitted" | "in_progress")) => Some(s),
        _ => None,
    };

    let fields = submissions::version_fields(&state.db, &ctx.org, form_id).await?;
    // No limit: an export that silently stopped at a page boundary would be
    // worse than no export at all.
    let rows = submissions::list(&state.db, &ctx.org, form_id, status, None, None).await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let files = filenames(&attachments::for_submissions(&state.db, &ctx.org, form_id, &ids).await?);
    let columns = responses::build_columns(&fields);
    let out = resolve(&state, &ctx, form_id, &fields, rows).await?;

    let mut csv = String::new();
    let mut header: Vec<String> = vec![
        "email".into(),
        "status".into(),
        "version".into(),
        "started_at".into(),
        "submitted_at".into(),
    ];
    header.extend(columns.iter().map(|c| c.label.clone()));
    write_row(&mut csv, &header);

    for submission in &out {
        let mut cells = vec![
            submission.email.clone(),
            submission.status.clone(),
            submission.version.to_string(),
            submission
                .first_opened_at
                .map(|t| t.to_rfc3339())
                .unwrap_or_default(),
            submission
                .submitted_at
                .map(|t| t.to_rfc3339())
                .unwrap_or_default(),
        ];
        cells.extend(columns.iter().map(|column| {
            submission
                .answers
                .get(&column.field_id)
                .map(|a| responses::render_cell(a, &column.options, &files))
                .unwrap_or_default()
        }));
        write_row(&mut csv, &cells);
    }

    let filename = format!("{}-responses.csv", slug(&form.title));
    Ok((
        [
            (CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (
                CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
        ],
        csv,
    )
        .into_response())
}

/// Serves one attachment to the team.
///
/// Scoped by org *and* by the submission in the path, so an attachment id from
/// another form or another tenant is simply not found.
pub async fn download_attachment(
    State(state): State<AppState>,
    ctx: Allow<caps::ResponseRead>,
    Path((form_id, submission_id, attachment_id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Response, AppError> {
    let (attachment, key) =
        attachments::for_team(&state.db, &ctx.org, form_id, submission_id, attachment_id)
            .await?
            .ok_or(AppError::NotFound)?;

    crate::routes::attachment_response(&state, &attachment, &key).await
}

/// Attachment id to filename, for rendering a file answer as words.
fn filenames(attachments: &[Attachment]) -> BTreeMap<Uuid, String> {
    attachments
        .iter()
        .map(|a| (a.id, a.filename.clone()))
        .collect()
}

/// Response counts per form, for the Submissions index.
pub async fn overview(
    State(state): State<AppState>,
    ctx: Allow<caps::ResponseRead>,
) -> Result<Json<serde_json::Value>, AppError> {
    let (forms, counts) = tokio::try_join!(
        forms::list(&state.db, &ctx.org, false),
        submissions::submitted_counts_by_form(&state.db, &ctx.org),
    )?;

    let by_form: BTreeMap<Uuid, (i64, i64)> =
        counts.into_iter().map(|(id, s, p)| (id, (s, p))).collect();

    let rows: Vec<serde_json::Value> = forms
        .into_iter()
        .map(|summary| {
            let (submitted, in_progress) = by_form.get(&summary.form.id).copied().unwrap_or((0, 0));
            json!({
                "form": summary.form,
                "submitted": submitted,
                "in_progress": in_progress,
            })
        })
        .collect();

    Ok(Json(json!({ "forms": rows })))
}

/// Attaches answers to a page of submission rows.
///
/// Submitted rows are read from `submission_answers`, drafts from the jsonb.
/// That split is the whole point of the two representations: the explode is what
/// analytics counts, so a submitted answer must be displayed from it, while a
/// draft only exists as jsonb.
async fn resolve(
    state: &AppState,
    ctx: &OrgCtx,
    form_id: Uuid,
    fields: &[VersionField],
    rows: Vec<SubmissionRow>,
) -> Result<Vec<SubmissionOut>, AppError> {
    let submitted_ids: Vec<Uuid> = rows
        .iter()
        .filter(|r| r.status == "submitted")
        .map(|r| r.id)
        .collect();

    let stored = if submitted_ids.is_empty() {
        Vec::new()
    } else {
        submissions::answer_rows(&state.db, &ctx.org, form_id, &submitted_ids).await?
    };

    let mut by_submission: BTreeMap<Uuid, Vec<responses::StoredAnswer>> = BTreeMap::new();
    for row in stored {
        by_submission
            .entry(row.submission_id)
            .or_default()
            .push(row);
    }

    // How many questions each version asked, so a row can say "3 of 8" without
    // the frontend having to fetch every version.
    let mut per_version: BTreeMap<Uuid, usize> = BTreeMap::new();
    // The ids too, not just the count: excluding the hidden means intersecting
    // with a version's actual field set, not subtracting a length.
    let mut version_fields: BTreeMap<Uuid, Vec<String>> = BTreeMap::new();
    for field in fields {
        *per_version.entry(field.form_version_id).or_default() += 1;
        version_fields
            .entry(field.form_version_id)
            .or_default()
            .push(field.field_id.clone());
    }

    Ok(rows
        .into_iter()
        .map(|row| {
            let answers = if row.status == "submitted" {
                by_submission
                    .get(&row.id)
                    .map(|rows| responses::rows_to_answers(rows))
                    .unwrap_or_default()
            } else {
                draft_answers(&row.answers)
            };

            // Both terms exclude the questions logic did not ask. Without
            // this a draft holding answers to hidden questions renders "12 of
            // 10", and a respondent who answered everything they were shown
            // never reaches 100%.
            let hidden: std::collections::HashSet<&str> =
                row.hidden_fields.iter().map(String::as_str).collect();
            let asked = version_fields.get(&row.form_version_id).map_or(0, |ids| {
                ids.iter()
                    .filter(|id| !hidden.contains(id.as_str()))
                    .count()
            });

            SubmissionOut {
                answered: answers
                    .keys()
                    .filter(|k| !hidden.contains(k.as_str()))
                    .count(),
                questions: asked,
                not_applicable: per_version
                    .get(&row.form_version_id)
                    .copied()
                    .unwrap_or(0)
                    .saturating_sub(asked),
                answers,
                id: row.id,
                email: row.email,
                status: row.status,
                invitation_status: row.invitation_status,
                form_version_id: row.form_version_id,
                version: row.version,
                first_opened_at: row.first_opened_at,
                last_saved_at: row.last_saved_at,
                submitted_at: row.submitted_at,
            }
        })
        .collect())
}

/// Reads a draft, applying the same blank rule the explode does.
///
/// Without that, a question a participant typed a space into would count as
/// answered here and as a skip everywhere else. A draft that will not parse
/// yields no answers rather than failing the page -- the only way it can happen
/// is a document written by an older schema.
fn draft_answers(raw: &serde_json::Value) -> AnswerMap {
    let parsed: AnswerMap = serde_json::from_value(raw.clone()).unwrap_or_default();
    parsed
        .into_iter()
        .filter(|(_, answer)| !answer.is_blank())
        .collect()
}

/// Choice and checkbox counts as one shape, so the view has a single bar chart
/// rather than one per field type. Grouped by option id; the label comes from
/// the merged column, which is the newest one offered for that id.
fn distribution(
    column: &Column,
    choices: &[(String, String, i64)],
    checkboxes: &[(String, bool, i64)],
) -> Option<serde_json::Value> {
    match column.field_type.as_str() {
        "single_select" | "multi_select" => Some(
            choices
                .iter()
                .filter(|(field_id, ..)| *field_id == column.field_id)
                .map(|(_, option_id, n)| {
                    let label = column
                        .options
                        .iter()
                        .find(|o| o.id == *option_id)
                        .map(|o| o.label.clone())
                        .unwrap_or_else(|| option_id.clone());
                    json!({ "key": option_id, "label": label, "n": n })
                })
                .collect::<Vec<_>>()
                .into(),
        ),
        "checkbox" => Some(
            checkboxes
                .iter()
                .filter(|(field_id, ..)| *field_id == column.field_id)
                .map(|(_, value, n)| {
                    json!({
                        "key": value.to_string(),
                        "label": if *value { "Yes" } else { "No" },
                        "n": n,
                    })
                })
                .collect::<Vec<_>>()
                .into(),
        ),
        _ => None,
    }
}

fn field_json(field: &&VersionField) -> serde_json::Value {
    json!({
        "field_id": field.field_id,
        "label": field.label,
        "field_type": field.field_type,
        "required": field.required,
        "options": field.options,
        "section_position": field.section_position,
        "field_position": field.field_position,
    })
}

/// CRLF, because that is what the CSV RFC says and what Excel expects.
fn write_row(out: &mut String, cells: &[String]) {
    let line: Vec<String> = cells.iter().map(|c| responses::csv_field(c)).collect();
    out.push_str(&line.join(","));
    out.push_str("\r\n");
}

/// A filename-safe form title. Deliberately conservative: the value ends up in a
/// `Content-Disposition` header, where a stray quote or newline is a header
/// injection rather than a cosmetic problem.
fn slug(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();

    let slug = cleaned.trim_matches('-').replace("--", "-");
    if slug.is_empty() { "form".into() } else { slug }
}
