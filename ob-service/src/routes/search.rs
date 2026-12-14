// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! `POST /api/search` -- one query across two indexes.
//!
//! **Forms** come from Postgres: titles, published question labels, and the
//! options a question offers. Exact, and current as of the last publish.
//!
//! **Responses** come from Urai: what participants answered, rendered to
//! Markdown at submit, and the files they uploaded. Ranked rather than exact,
//! and a few seconds behind an upload.
//!
//! The two are separate capabilities, so an organization that wants its people
//! to find a form without letting them grep every CV in the tenant can say so
//! in one line of `auth::capabilities`.
//!
//! ## Why a hit is not a result until we have re-read it
//!
//! The tag filter that scopes a search is a filter and not a credential: it
//! narrows what Urai looks at, and it would keep doing its job perfectly while
//! returning a passage this organization does not own if a tag were ever wrong.
//!
//! What makes a result safe is [`knowledge::submissions_by_document`]: every
//! hit's `document.id` is looked up against our own `submissions`, scoped by
//! `&OrgId`, and a hit that does not resolve is **dropped**. A caller therefore
//! cannot be shown a passage from a response they could not open directly, even
//! if Urai returned one.

use std::collections::HashMap;

use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::auth::capabilities::Capability;
use crate::auth::extract::OrgCtx;
use crate::auth::ids::OrgId;
use crate::error::AppError;
use crate::repo::{forms, knowledge, projects, search};
use crate::state::AppState;

/// Passages, not documents -- one document can contribute several.
const DEFAULT_PASSAGES: i64 = 8;
const MAX_PASSAGES: i64 = 100;
const DEFAULT_FORMS: i64 = 10;
const MAX_FORMS: i64 = 50;
/// Below this a substring search matches most of the corpus and ranks nothing.
const MIN_QUERY: usize = 2;

#[derive(serde::Deserialize)]
pub struct SearchBody {
    query: String,
    /// `all` (the default), `forms`, or `responses`.
    #[serde(default)]
    scope: Option<String>,
    /// Narrows the response search to one form. Absent searches the whole
    /// organization.
    #[serde(default)]
    form_id: Option<Uuid>,
    /// Narrows the response search to **one response**, and outranks `form_id`.
    ///
    /// This is the scope the chat beside a response uses, and it is why that
    /// chat no longer mounts a knowledge collection at all. A collection holds
    /// a whole form, and the three knowledge tools that reach one are scoped by
    /// arguments the model chooses -- which it demonstrably does not pass. Here
    /// the narrowing is a tag the service writes from an id it has already
    /// checked, so there is nothing for the model to forget.
    #[serde(default)]
    submission_id: Option<Uuid>,
    /// Narrows the response search to the forms feeding **one board**.
    ///
    /// A form feeds at most one project (`forms.project_id`), so this is the
    /// set of forms that project owns and nothing else. It sits between
    /// `form_id` and the whole organization in the precedence order, and it is
    /// the scope the board's own search box uses.
    #[serde(default)]
    project_id: Option<Uuid>,
    /// Passages to return, and how many to skip. There is no total; page until
    /// `has_more` is false.
    #[serde(default)]
    limit: Option<i64>,
    #[serde(default)]
    offset: Option<i64>,
    #[serde(default)]
    include_archived: Option<bool>,
}

pub async fn search(
    State(state): State<AppState>,
    ctx: OrgCtx,
    Json(body): Json<SearchBody>,
) -> Result<Json<Value>, AppError> {
    let query = body.query.trim();
    if query.chars().count() < MIN_QUERY {
        return Err(AppError::InvalidQuery);
    }

    // The scope decides which capabilities this call needs, and the scope is in
    // the body -- so the check is here rather than in the signature. An
    // explicit scope the caller may not search is a 403; `all` searches
    // whatever they may and says which that was, because silently returning
    // half an answer as though it were whole is how a search misleads.
    let (want_forms, want_responses) = match body.scope.as_deref() {
        Some("forms") => {
            ctx.require(Capability::SearchForms)?;
            (true, false)
        }
        Some("responses") => {
            ctx.require(Capability::SearchResponses)?;
            (false, true)
        }
        // A search about one person is not a search for a form. Naming a
        // submission means the responses half and only that, unless the caller
        // asked for something else outright.
        None if body.submission_id.is_some() => {
            ctx.require(Capability::SearchResponses)?;
            (false, true)
        }
        _ => {
            let forms = ctx.can(Capability::SearchForms);
            let responses = ctx.can(Capability::SearchResponses);
            if !forms && !responses {
                ctx.require(Capability::SearchForms)?;
            }
            (forms, responses)
        }
    };

    let include_archived = body.include_archived.unwrap_or(false);

    // A form id is a claim about which form, and it is checked the same way
    // every other handler checks one: an org-scoped read that 404s rather than
    // 403s, so the response never confirms that the id names something in
    // another organization.
    // A submission id outranks a form id: it is the narrower claim, and the
    // form it belongs to is a fact we look up rather than one the caller
    // asserts. Both are checked the same way every other id here is -- an
    // org-scoped read that 404s, so the response never confirms that an id
    // names something in another organization.
    let submission = match body.submission_id {
        Some(id) => Some((
            id,
            knowledge::form_of_submission(&state.db, &ctx.org, id)
                .await?
                .ok_or(AppError::NotFound)?,
        )),
        None => None,
    };

    let form = match submission.map(|(_, form_id)| form_id).or(body.form_id) {
        Some(id) => Some(
            forms::get(&state.db, &ctx.org, id)
                .await?
                .ok_or(AppError::NotFound)?,
        ),
        None => None,
    };

    // A project id is a claim about a project, so it is checked as one --
    // resolved inside the caller's org and behind `ProjectRead`, even when a
    // narrower scope is also present and will win. An id that goes unread is an
    // id whose permission went unasked.
    let project_forms = match body.project_id {
        Some(id) => {
            ctx.require(Capability::ProjectRead)?;
            projects::get(&state.db, &ctx.org, id)
                .await?
                .ok_or(AppError::NotFound)?;
            Some(
                projects::attached_forms(&state.db, &ctx.org, id)
                    .await?
                    .into_iter()
                    .map(|f| f.id)
                    .collect::<Vec<_>>(),
            )
        }
        None => None,
    };

    let form_matches = if want_forms {
        search::forms(
            &state.db,
            &ctx.org,
            query,
            include_archived,
            clamp(body.limit, DEFAULT_FORMS, MAX_FORMS),
        )
        .await?
    } else {
        Vec::new()
    };

    let responses = if want_responses {
        response_search(
            &state,
            &ctx,
            query,
            Scope {
                submission: submission.map(|(id, _)| id),
                form: form.as_ref().map(|f| f.id),
                project_forms: project_forms.clone(),
                include_archived,
            },
            clamp(body.limit, DEFAULT_PASSAGES, MAX_PASSAGES),
            body.offset.unwrap_or(0).max(0),
        )
        .await?
    } else {
        // Not searched, which `searched` already says. `available` describes the
        // deployment rather than this call, so it must not report "there is no
        // index" merely because this caller did not ask us to read it.
        json!({
            "results": [],
            "has_more": false,
            "available": state.urai.is_some(),
        })
    };

    let mut searched = Vec::new();
    if want_forms {
        searched.push("forms");
    }
    if want_responses {
        searched.push("responses");
    }

    Ok(Json(json!({
        "query": query,
        "searched": searched,
        "form_id": form.as_ref().map(|f| f.id),
        "project_id": body.project_id,
        "submission_id": submission.map(|(id, _)| id),
        "forms": form_matches
            .into_iter()
            .map(|m| json!({
                "id": m.id,
                "title": m.title,
                "description": m.description,
                "status": m.status,
                "archived": m.archived,
                "updated_at": m.updated_at,
                "matched": { "title": m.title_match, "fields": m.fields },
            }))
            .collect::<Vec<_>>(),
        "responses": responses,
    })))
}

/// The Urai half: search, then re-read every hit against our own rows.
/// What a response search is confined to.
///
/// One struct rather than three arguments because they are one decision: which
/// tag to filter on. `submission` outranks `form`, and neither being set means
/// the whole organization.
struct Scope {
    submission: Option<Uuid>,
    form: Option<Uuid>,
    /// The forms feeding one board. `Some(vec![])` is a board with no forms
    /// attached, which is not the same thing as `None`.
    project_forms: Option<Vec<Uuid>>,
    include_archived: bool,
}

impl Scope {
    /// The tags to search with: always one **kind**, always the narrowest
    /// available.
    ///
    /// Urai matches tags on *any*, and every document carries all of `ob`,
    /// `org:`, `form:` and `submission:`. So the rule is not "one tag" but one
    /// *kind* of tag. Mixing kinds widens: `["org:A", "form:B"]` is every
    /// document in org A **plus** every document of form B, in any org.
    ///
    /// Several tags of one kind is a different thing -- a union of exactly
    /// those forms, which is what a board is. The ids are ours, generated here
    /// and read back out of `forms` under this caller's `OrgId`, so the union
    /// cannot reach past the tenant however Urai resolves it.
    fn tags(&self, org: &OrgId) -> Vec<String> {
        match (self.submission, self.form, self.project_forms.as_deref()) {
            (Some(id), _, _) => vec![format!("submission:{id}")],
            (None, Some(id), _) => vec![format!("form:{id}")],
            (None, None, Some(ids)) => ids.iter().map(|id| format!("form:{id}")).collect(),
            (None, None, None) => vec![format!("org:{org}")],
        }
    }
}

async fn response_search(
    state: &AppState,
    ctx: &OrgCtx,
    query: &str,
    scope: Scope,
    limit: i64,
    offset: i64,
) -> Result<Value, AppError> {
    // No API key means nothing was ever indexed. That is a deployment state
    // rather than a failure, and it is reported as one: an empty `results` with
    // `available: false` says "there is no index", where a bare empty list
    // would say "nothing matched".
    let Some(urai) = state.urai.as_ref() else {
        return Ok(json!({ "results": [], "has_more": false, "available": false }));
    };

    let tags = scope.tags(&ctx.org);

    // A board with no forms attached. Empty tags is "filter by nothing", which
    // is the whole organization -- the one way this scope could widen a search
    // instead of narrowing it. It searches nothing instead.
    if tags.is_empty() {
        return Ok(json!({ "results": [], "has_more": false, "available": true }));
    }

    let page = urai
        .search(query, &tags, limit, offset)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "urai search failed");
            AppError::Internal(anyhow::anyhow!("search is unavailable"))
        })?;

    // Keyed on the document, not on its collection. A collection now holds a
    // whole form, so it says which form a hit came from and not which person --
    // and the person is what a result has to name.
    let document_ids: Vec<Uuid> = page.results.iter().map(|hit| hit.document.id).collect();

    let subjects = knowledge::submissions_by_document(&state.db, &ctx.org, &document_ids)
        .await?
        .into_iter()
        .map(|s| (s.document_id, s))
        .collect::<HashMap<_, _>>();

    let mut results = Vec::new();
    let mut dropped = 0usize;
    let mut dropped_from = std::collections::BTreeSet::new();

    for hit in page.results {
        let Some(subject) = subjects.get(&hit.document.id) else {
            // Either an orphan -- a document whose submission is gone, or one
            // still being re-indexed -- or a document belonging to a tenant
            // that is not this one. We cannot tell them apart from here and
            // must not try: both are "not yours".
            dropped += 1;
            dropped_from.insert(hit.document.collection_id);
            continue;
        };

        if subject.archived && !scope.include_archived {
            continue;
        }

        // The board scope re-read, and the reason it is here rather than left
        // to the tags: a tag is a filter and not a credential. `form:` tags
        // narrow what Urai looks at; this is what makes a hit from outside the
        // board impossible to return whatever the index does.
        if let Some(ids) = scope.project_forms.as_deref()
            && !ids.contains(&subject.form_id)
        {
            dropped += 1;
            dropped_from.insert(hit.document.collection_id);
            continue;
        }

        results.push(json!({
            "submission_id": subject.submission_id,
            "form_id": subject.form_id,
            "form_title": subject.form_title,
            "email": subject.email,
            "status": subject.status,
            "submitted_at": subject.submitted_at,
            "document": { "id": hit.document.id, "name": hit.document.name },
            "score": hit.score,
            "passages": hit.passages
                .iter()
                .map(|p| json!({
                    "seq": p.seq,
                    "page": p.page,
                    "section": p.section,
                    "reference": p.reference,
                    "score": p.score,
                    "content": p.content,
                }))
                .collect::<Vec<_>>(),
        }));
    }

    if dropped > 0 {
        // Loud, because the ordinary number is zero. The collections are named
        // so the two causes can be told apart without a second query: one of
        // ours is an orphaned or still-reindexing document, and one that is not
        // is a tag that stopped scoping.
        tracing::warn!(
            dropped,
            collections = ?dropped_from,
            org = ctx.org.as_str(),
            tags = ?tags,
            "search hits dropped: no submission in this organization owns them"
        );
    }

    Ok(json!({
        "results": results,
        "has_more": page.has_more,
        "available": true,
    }))
}

fn clamp(requested: Option<i64>, default: i64, max: i64) -> i64 {
    requested.unwrap_or(default).clamp(1, max)
}
