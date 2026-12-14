// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// No usable credential was presented. Deliberately carries no detail: the
    /// caller learns only that it failed, never why.
    #[error("unauthorized")]
    Unauthorized,

    /// Authenticated, but the session has no active organization. Distinct from
    /// `Unauthorized` because the frontend acts on it (prompt to pick an org).
    #[error("no active organization")]
    NoActiveOrg,

    #[error("forbidden")]
    Forbidden,

    /// A session token that verified, presented without the shared secret the
    /// Urai agent sends as `X-API-Key`. Distinct from `Unauthorized` so a
    /// misconfigured agent reads "set the secret", not "your token expired" --
    /// and it says nothing to a caller who could not produce a valid token.
    #[error("agent caller key missing or wrong")]
    CallerKeyRejected,

    /// The search term was too short to rank anything. A bad request rather
    /// than an empty result: "nothing matched" and "you did not search for
    /// anything" call for different words in the interface.
    #[error("search query is too short")]
    InvalidQuery,

    /// Also returned for cross-tenant reads: a form in another org is *absent*,
    /// not forbidden, so the response leaks nothing about its existence.
    #[error("not found")]
    NotFound,

    /// The form is not accepting writes -- closed, not yet open, or already
    /// submitted. Distinct from Forbidden because it is about the form's
    /// window, not the caller's identity.
    #[error("form is not accepting responses")]
    Closed,

    /// The request body was larger than this deployment accepts. Distinct from
    /// `Invalid` because nothing was read: there is no field to point at, and
    /// the client should not retry the same bytes.
    #[error("payload too large")]
    TooLarge,

    /// The document was well-formed JSON but broke the schema rules. Carries the
    /// issue list so the builder can highlight the offending field rather than
    /// showing a bare message.
    #[error("invalid document")]
    Invalid(Vec<crate::domain::validate::SchemaIssue>),

    #[error(transparent)]
    Database(#[from] sqlx::Error),

    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl AppError {
    fn parts(&self) -> (StatusCode, &'static str) {
        match self {
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::NoActiveOrg => (StatusCode::FORBIDDEN, "no_active_org"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden"),
            Self::CallerKeyRejected => (StatusCode::UNAUTHORIZED, "caller_key_rejected"),
            Self::InvalidQuery => (StatusCode::BAD_REQUEST, "invalid_query"),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            Self::Closed => (StatusCode::CONFLICT, "form_closed"),
            Self::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "file_too_large"),
            Self::Invalid(_) => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_document"),
            Self::Database(_) | Self::Internal(_) => {
                (StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
            }
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = self.parts();

        // Internal faults are logged in full and reported as an opaque code.
        if status == StatusCode::INTERNAL_SERVER_ERROR {
            tracing::error!(error = ?self, "request failed");
        }

        let body = match &self {
            Self::Invalid(issues) => json!({ "error": code, "issues": issues }),
            _ => json!({ "error": code }),
        };

        (status, Json(body)).into_response()
    }
}
