// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The Urai Knowledge API: collections of documents an agent can search.
//!
//! A participant's uploads and their answers are pushed here so the chat beside
//! a response can read them. One collection per form, with a folder per
//! submission.
//!
//! Two properties of this API shape everything below:
//!
//! * **Indexing is asynchronous.** A push returns `202` and a `pending`
//!   document; it becomes searchable some tens of seconds later. Nothing here
//!   waits for that, and no caller should.
//! * **Only some formats can be read.** PDF, Word, PowerPoint, Markdown and
//!   plain text. Anything else is a `415` before a byte is stored, so
//!   [`indexable`] refuses it here rather than spending a request to be told.
//!
//! The credential is an organization-wide API key with write authority over
//! every collection. It stays in this process; see [`Config::urai_api_key`].
//!
//! [`Config::urai_api_key`]: crate::config::Config::urai_api_key

use std::time::Duration;

use reqwest::StatusCode;
use serde::Deserialize;
use uuid::Uuid;

use crate::config::Config;

/// A collection, as much of one as we ever need. The id is what we store, and
/// what the widget mounts; the slug is only ever an input, so it is not read
/// back off the response.
#[derive(Debug, Clone, Deserialize)]
pub struct Collection {
    pub id: Uuid,
}

/// A document. `status` is `pending`, `processing`, `ready` or `failed`; it is
/// always one of the first two here, because we never poll from the push.
#[derive(Debug, Clone, Deserialize)]
pub struct Document {
    pub id: Uuid,
    pub status: String,
    /// Why Urai could not read it. Present only when `status` is `failed` --
    /// a scanned page with no OCR-able text is the usual cause.
    #[serde(default)]
    pub error: Option<String>,
}

/// One document that matched, with every passage of it that did.
///
/// `document.id` is the load-bearing field. It is how a hit is turned back into
/// a submission we own -- see `repo::knowledge::submissions_by_document` -- and
/// a hit that resolves to nothing is dropped rather than returned. The tag
/// filter narrows the search; that lookup is what proves the result belongs to
/// the caller.
///
/// `collection_id` identifies the *form*, not the person: a collection holds a
/// whole form's responses, one folder each. It is kept because it is what a
/// dropped hit should be reported against -- an id that is one of ours points
/// at an orphan, and one that is not points at a tag that stopped scoping.
#[derive(Debug, Clone, Deserialize)]
pub struct SearchHit {
    pub document: SearchDocument,
    pub score: f64,
    pub passages: Vec<Passage>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SearchDocument {
    pub id: Uuid,
    pub name: String,
    pub collection_id: Uuid,
}

/// One matching passage. `page` and `section` are absent for a format that has
/// neither, and Urai does not invent them; `reference` is the whole citation
/// already rendered -- `p. 4`, `Billing > Refunds`, `excerpt 13` -- which is
/// what a caller should print rather than reassembling the parts.
#[derive(Debug, Clone, Deserialize)]
pub struct Passage {
    pub seq: i32,
    #[serde(default)]
    pub page: Option<i32>,
    #[serde(default)]
    pub section: Option<String>,
    #[serde(default)]
    pub reference: Option<String>,
    pub score: f64,
    pub content: String,
}

/// A page of passages. There is no total: the index cannot report a match count
/// honestly, so Urai asks for one passage more than you wanted and reports
/// whether it was there.
#[derive(Debug, Clone, Deserialize)]
pub struct SearchPage {
    #[serde(default)]
    pub results: Vec<SearchHit>,
    pub has_more: bool,
}

/// What went wrong, split by the only question a caller actually asks: is it
/// worth trying again?
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// Urai answered, and said no. `code` is its own machine-readable one --
    /// `collection_exists`, `unsupported_file_type`, `not_ready` and friends.
    #[error("urai {status}: {code} - {message}")]
    Api {
        status: StatusCode,
        code: String,
        message: String,
    },

    /// Never reached Urai, or Urai could not answer. Always worth retrying.
    #[error(transparent)]
    Transport(#[from] reqwest::Error),
}

impl Error {
    /// Whether trying the same request again could ever produce a different
    /// answer.
    ///
    /// The split matters because the worker's alternative to retrying is to
    /// give up and record why. A `415` retried on a timer is a loop that never
    /// terminates and never tells anybody; a `502` given up on immediately
    /// loses a document to a blip.
    pub fn is_retryable(&self) -> bool {
        match self {
            Self::Transport(_) => true,
            Self::Api { status, .. } => {
                status.is_server_error() || *status == StatusCode::TOO_MANY_REQUESTS
            }
        }
    }

    /// Urai's own error code, for recording against the row that failed.
    pub fn code(&self) -> &str {
        match self {
            Self::Api { code, .. } => code,
            Self::Transport(_) => "transport",
        }
    }
}

type Result<T> = std::result::Result<T, Error>;

pub struct Knowledge {
    http: reqwest::Client,
    /// Without a trailing slash.
    base: String,
    key: String,
}

impl Knowledge {
    /// `None` when no API key is set, which is how the whole feature is turned
    /// off. Every call site holds an `Option` for that reason rather than this
    /// returning a client that fails on use: "not configured" is a state the
    /// service runs in happily, not an error to report per request.
    pub fn from_config(config: &Config) -> Option<Self> {
        let key = config.urai_api_key.clone()?;

        Some(Self {
            // Indexing is somebody else's background job, so these timeouts
            // bound our own worker's patience, not Urai's work.
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(60))
                .connect_timeout(Duration::from_secs(10))
                .build()
                .expect("building an http client with no proxy or tls override cannot fail"),
            base: config.urai_knowledge_base_url.clone(),
            key,
        })
    }

    pub async fn create_collection(&self, name: &str, description: &str) -> Result<Collection> {
        let res = self
            .http
            .post(format!("{}/collections", self.base))
            .bearer_auth(&self.key)
            .json(&serde_json::json!({ "name": name, "description": description }))
            .send()
            .await?;

        parse(res).await
    }

    /// One collection by slug or uuid. `None` for a collection this key cannot
    /// see, which includes one that never existed -- Urai reports another
    /// organization's collection as absent, and so do we.
    pub async fn collection(&self, reference: &str) -> Result<Option<Collection>> {
        let res = self
            .http
            .get(format!("{}/collections/{reference}", self.base))
            .bearer_auth(&self.key)
            .send()
            .await?;

        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }

        parse(res).await.map(Some)
    }

    /// Pushes one file. `202` normally, `200` when the identical bytes are
    /// already in this collection -- which is what makes a retry after a
    /// timeout safe, and why the worker does not need to check first.
    pub async fn put_file(
        &self,
        collection: Uuid,
        path: &str,
        filename: &str,
        content_type: &str,
        bytes: Vec<u8>,
        tags: &[String],
    ) -> Result<Document> {
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name(filename.to_string())
            .mime_str(content_type)
            .unwrap_or_else(|_| {
                // A content type we stored but reqwest will not parse. The
                // extension is what Urai reads first anyway.
                reqwest::multipart::Part::bytes(Vec::new()).file_name(filename.to_string())
            });

        let mut form = reqwest::multipart::Form::new().part("file", part);
        // Urai creates the folder and every missing ancestor, so there is no
        // folder to make first and nothing to race over.
        form = form.text("path", path.to_string());
        for tag in tags {
            form = form.text("tags", tag.clone());
        }

        let res = self
            .http
            .post(format!("{}/collections/{collection}/documents", self.base))
            .bearer_auth(&self.key)
            .multipart(form)
            .send()
            .await?;

        parse(res).await
    }

    /// Pushes Markdown. Urai appends `.md` to a name that has no such ending.
    ///
    /// Text is **never** treated as a duplicate: posting the same content twice
    /// makes two documents. So a caller replacing one must delete the old id,
    /// which is why the submission row remembers it.
    pub async fn put_text(
        &self,
        collection: Uuid,
        path: &str,
        name: &str,
        content: &str,
        tags: &[String],
    ) -> Result<Document> {
        let res = self
            .http
            .post(format!(
                "{}/collections/{collection}/documents/text",
                self.base
            ))
            .bearer_auth(&self.key)
            .json(&serde_json::json!({
                "path": path,
                "name": name,
                "content": content,
                "tags": tags,
            }))
            .send()
            .await?;

        parse(res).await
    }

    /// One document's status: `pending`, `processing`, `ready` or `failed`.
    ///
    /// `None` for a document that is gone -- deleted from the Urai side, most
    /// likely by a person on the Knowledge page -- which a poller must treat as
    /// terminal rather than as a reason to keep asking.
    pub async fn document(&self, id: Uuid) -> Result<Option<Document>> {
        let res = self
            .http
            .get(format!("{}/documents/{id}", self.base))
            .bearer_auth(&self.key)
            .send()
            .await?;

        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }

        parse(res).await.map(Some)
    }

    /// Deletes a document. A `404` is success: the row is gone either way, and
    /// the job that asked for this must not retry forever over it.
    pub async fn delete_document(&self, id: Uuid) -> Result<()> {
        let res = self
            .http
            .delete(format!("{}/documents/{id}", self.base))
            .bearer_auth(&self.key)
            .send()
            .await?;

        discard_404(res).await
    }

    /// Passages matching `query`, across every document carrying one of `tags`.
    ///
    /// **`tags` matches on any, not on all.** A document carrying `form:A` or
    /// `org:B` matches `["form:A", "org:B"]`, so passing two tags widens the
    /// search rather than narrowing it. Every caller here therefore passes
    /// exactly one, and it is always the narrowest one available: `form:{id}`
    /// for one form, `org:{id}` for the whole organization. Every hit is checked
    /// against our own rows afterwards, because a tag narrows a search but does
    /// not prove who owns a result.
    ///
    /// `limit` and `offset` count passages rather than documents, so a page can
    /// hold fewer documents than passages. Urai caps `limit` at 100.
    pub async fn search(
        &self,
        query: &str,
        tags: &[String],
        limit: i64,
        offset: i64,
    ) -> Result<SearchPage> {
        let res = self
            .http
            .post(format!("{}/search", self.base))
            .bearer_auth(&self.key)
            .json(&serde_json::json!({
                "query": query,
                "tags": tags,
                "limit": limit,
                "offset": offset,
            }))
            .send()
            .await?;

        parse(res).await
    }

    /// Deletes a collection, its documents and their passages. Also `404`-safe.
    pub async fn delete_collection(&self, reference: &str) -> Result<()> {
        let res = self
            .http
            .delete(format!("{}/collections/{reference}", self.base))
            .bearer_auth(&self.key)
            .send()
            .await?;

        discard_404(res).await
    }
}

/// Whether Urai has a reader for this file.
///
/// PDF, Word, PowerPoint, Markdown and plain text, and nothing else -- a form
/// author's `accept` list routinely includes images, CSV and spreadsheets, and
/// pushing one costs a request to be told `415`. Checking the extension first
/// mirrors what Urai itself does.
///
/// The consequence is visible in the product rather than hidden: an attachment
/// that fails this is recorded `skipped`, and the response page says so. A
/// reviewer who assumes the chat has read every file is worse off than one who
/// knows it has not.
pub fn indexable(filename: &str, content_type: &str) -> bool {
    const EXTENSIONS: [&str; 7] = [
        ".pdf",
        ".docx",
        ".pptx",
        ".md",
        ".markdown",
        ".txt",
        ".text",
    ];
    const TYPES: [&str; 6] = [
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "text/markdown",
        "text/plain",
        "text/x-markdown",
    ];

    let filename = filename.to_ascii_lowercase();
    if EXTENSIONS.iter().any(|ext| filename.ends_with(ext)) {
        return true;
    }

    // The extension is what Urai reads first, so this only rescues a file named
    // without one. `text/plain; charset=utf-8` must still match.
    let content_type = content_type.to_ascii_lowercase();
    let content_type = content_type.split(';').next().unwrap_or_default().trim();
    TYPES.contains(&content_type)
}

/// Reads a success body, or turns a failure into [`Error::Api`].
async fn parse<T: serde::de::DeserializeOwned>(res: reqwest::Response) -> Result<T> {
    let status = res.status();
    if status.is_success() {
        return Ok(res.json().await?);
    }

    Err(api_error(status, res.text().await.unwrap_or_default()))
}

async fn discard_404(res: reqwest::Response) -> Result<()> {
    let status = res.status();
    if status.is_success() || status == StatusCode::NOT_FOUND {
        return Ok(());
    }

    Err(api_error(status, res.text().await.unwrap_or_default()))
}

/// Urai's error envelope, which the Chat Completions API shares:
/// `{"error": {"message": ..., "type": ..., "code": ...}}`.
///
/// A body that is not that shape still has to produce an error -- a proxy's
/// HTML 502 is the common case -- so the code falls back to the status.
fn api_error(status: StatusCode, body: String) -> Error {
    #[derive(Deserialize)]
    struct Envelope {
        error: Inner,
    }
    #[derive(Deserialize)]
    struct Inner {
        #[serde(default)]
        message: String,
        #[serde(default)]
        code: Option<String>,
    }

    let (code, message) = match serde_json::from_str::<Envelope>(&body) {
        Ok(e) => (
            e.error.code.unwrap_or_else(|| status.as_u16().to_string()),
            e.error.message,
        ),
        Err(_) => (
            status.as_u16().to_string(),
            body.chars().take(200).collect(),
        ),
    };

    Error::Api {
        status,
        code,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_formats_urai_reads() {
        assert!(indexable("cv.pdf", "application/pdf"));
        assert!(indexable("Scope Of Work.DOCX", "application/octet-stream"));
        assert!(indexable("deck.pptx", ""));
        assert!(indexable("notes.md", "text/plain"));
        assert!(indexable("readme.markdown", ""));
        assert!(indexable("transcript.txt", ""));
    }

    #[test]
    fn refuses_the_formats_it_does_not() {
        assert!(!indexable("site-photo.png", "image/png"));
        assert!(!indexable("payroll.csv", "text/csv"));
        assert!(!indexable("budget.xlsx", "application/vnd.ms-excel"));
        assert!(!indexable("bundle.zip", "application/zip"));
    }

    /// A browser that sends no extension is the one case worth rescuing from
    /// the content type, and only for the types Urai names.
    #[test]
    fn falls_back_to_the_content_type_for_a_file_with_no_extension() {
        assert!(indexable("upload", "application/pdf"));
        assert!(indexable("upload", "text/plain; charset=utf-8"));
        assert!(!indexable("upload", "application/octet-stream"));
    }

    /// A `.pdf.exe` is not a PDF, and `accepts` upstream would already have
    /// refused it -- but this must not be the thing that lets one through.
    #[test]
    fn matches_the_end_of_the_name_only() {
        assert!(!indexable("cv.pdf.exe", "application/octet-stream"));
    }

    #[test]
    fn a_server_error_is_worth_retrying_and_a_rejected_file_is_not() {
        let unsupported = api_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            r#"{"error":{"message":"no reader","code":"unsupported_file_type"}}"#.into(),
        );
        assert!(!unsupported.is_retryable());
        assert_eq!(unsupported.code(), "unsupported_file_type");

        let upstream = api_error(StatusCode::BAD_GATEWAY, "<html>nope</html>".into());
        assert!(upstream.is_retryable());
        assert_eq!(upstream.code(), "502");
    }
}
