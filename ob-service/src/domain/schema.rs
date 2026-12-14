// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The form authoring document.
//!
//! These types are the single source of truth for a form's shape. They are
//! stored as jsonb on `form_versions.schema`, exported to TypeScript for the
//! builder (see `bindings`), and reused at submit time to validate a
//! participant's answers against the exact version they were served.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Format version of this document, distinct from `form_versions.version`.
/// Costs one integer now and is the only thing that makes migrating every
/// stored document tractable later.
pub const CURRENT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "schema.ts")]
pub struct FormSchema {
    pub schema_version: u32,
    /// How the participant meets this form: one scrolling page, or one page at
    /// a time. Lives here rather than on the `forms` row because a page break
    /// is section structure, and a participant pinned to a version must keep
    /// meeting the form the way that version was authored.
    #[serde(default)]
    pub pagination: Pagination,
    pub sections: Vec<Section>,
    /// Cross-field checks that run at submit. Kept on the document rather than
    /// on a field because a rule is *about* a relationship between two answers
    /// and belongs to neither of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<Rule>,
}

/// Whether the participant is shown the whole form at once.
///
/// Additive with a serde default, so every document written before pages
/// existed reads back as `Single` -- which is what it is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "schema.ts", rename_all = "snake_case")]
pub enum Pagination {
    #[default]
    Single,
    Paged,
}

/// A cross-field check, with the message the author wants a participant to see.
///
/// `field` is optional and names where the message appears; a rule without one
/// is reported against the form as a whole. It is never a *key* -- issue paths
/// address fields by id, because that is what the participant page resolves
/// back to a label.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "schema.ts")]
pub struct Rule {
    pub id: String,
    /// CEL predicate that must hold. An expression that errors is treated as
    /// holding -- a rule nobody can see must never trap a participant.
    pub expression: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub field: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "schema.ts")]
pub struct Section {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    /// CEL predicate; absent means always shown. A hidden section hides every
    /// field inside it, whatever their own `visible_if` says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub visible_if: Option<String>,
    /// In a paged form, this section continues the previous page rather than
    /// opening one. Meaningless on the first section, which always opens page
    /// one, and ignored entirely when the form is `Single`.
    ///
    /// Negative on purpose: absent means the obvious thing -- one page per
    /// section -- so turning a form paged needs no rewrite of its sections.
    /// TypeScript sees it as optional, as it does `rules`: ts-rs follows
    /// `skip_serializing_if`, and false really is absent on the wire.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continues_page: bool,
    pub fields: Vec<Field>,
}

/// Fields nest inside their section rather than carrying a `section_id`, so
/// reordering is an array splice and a field cannot reference a section that
/// does not exist.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "schema.ts")]
pub struct Field {
    pub id: String,
    /// Optional author-facing name, used in expressions and as the CSV header.
    /// An *alias*: the id remains the identity, so renaming a key never touches
    /// a stored answer. Unique in the same namespace as field ids, because an
    /// expression resolves `answers.x` against either.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub key: Option<String>,
    pub label: String,
    pub help: Option<String>,
    pub required: bool,
    /// CEL predicate; absent means always shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub visible_if: Option<String>,
    /// CEL predicate that makes an otherwise-optional question mandatory.
    /// Only consulted for a field that is visible.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub required_if: Option<String>,
    #[serde(flatten)]
    #[ts(flatten)]
    pub kind: FieldKind,
}

/// A choice in a select field. Options carry opaque ids for the same reason
/// fields do: renaming "M" to "Medium" must not orphan every answer already
/// submitted against it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "schema.ts")]
pub struct Choice {
    pub id: String,
    /// Optional author-facing name, so a condition reads `answers.role == "eng"`
    /// rather than naming an opaque option id. Unique within its field only --
    /// two selects will both want `yes`. Stored answers keep the id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub key: Option<String>,
    pub label: String,
}

/// `Email` and `Checkbox` are empty struct variants rather than unit variants:
/// serde emits `{"type":"email"}` either way, but ts-rs's `tag` attribute
/// requires struct variants.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(
    export,
    export_to = "schema.ts",
    tag = "type",
    rename_all = "snake_case"
)]
pub enum FieldKind {
    ShortText {
        max_length: Option<u32>,
    },
    LongText {
        max_length: Option<u32>,
    },
    Number {
        min: Option<f64>,
        max: Option<f64>,
        integer: bool,
    },
    Date {
        min: Option<chrono::NaiveDate>,
        max: Option<chrono::NaiveDate>,
    },
    Email {},
    SingleSelect {
        options: Vec<Choice>,
    },
    MultiSelect {
        options: Vec<Choice>,
        min_selected: Option<u32>,
        max_selected: Option<u32>,
    },
    Checkbox {},
    File {
        accept: Vec<String>,
        max_size_bytes: Option<u32>,
        max_files: u32,
    },
    /// Not a question: a paragraph the author writes *to* participants, in the
    /// same markdown as a section's description, placed between questions. It
    /// takes no answer, so it is never required, has no expression name, and
    /// is not projected into `form_version_fields` -- see [`is_question`].
    ///
    /// [`is_question`]: FieldKind::is_question
    TextBlock {
        body: String,
    },
}

impl FieldKind {
    /// Stable discriminator written to `form_version_fields.field_type`.
    pub fn type_name(&self) -> &'static str {
        match self {
            Self::ShortText { .. } => "short_text",
            Self::LongText { .. } => "long_text",
            Self::Number { .. } => "number",
            Self::Date { .. } => "date",
            Self::Email {} => "email",
            Self::SingleSelect { .. } => "single_select",
            Self::MultiSelect { .. } => "multi_select",
            Self::Checkbox {} => "checkbox",
            Self::File { .. } => "file",
            Self::TextBlock { .. } => "text_block",
        }
    }

    /// False for content that sits among the questions but asks nothing. Every
    /// place that treats the fields as a list of questions -- answers, required,
    /// expressions, the published projection -- filters on this.
    pub fn is_question(&self) -> bool {
        !matches!(self, Self::TextBlock { .. })
    }

    pub fn options(&self) -> Option<&[Choice]> {
        match self {
            Self::SingleSelect { options } | Self::MultiSelect { options, .. } => Some(options),
            _ => None,
        }
    }
}

impl Default for FormSchema {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            pagination: Pagination::default(),
            sections: Vec::new(),
            rules: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The whole reason both new fields are defaulted: every document already
    /// in `form_versions.schema` predates pages and must read back as the form
    /// it is -- one page, with every section starting one if it is ever paged.
    #[test]
    fn a_document_written_before_pages_reads_as_a_single_page() {
        let json = serde_json::json!({
            "schema_version": 1,
            "sections": [{
                "id": "sec_aaaaaaaa", "title": "S", "description": null, "fields": []
            }]
        });

        let schema: FormSchema = serde_json::from_value(json).unwrap();
        assert!(matches!(schema.pagination, Pagination::Single));
        assert!(!schema.sections[0].continues_page);
    }

    #[test]
    fn pages_round_trip_and_the_default_stays_off_the_wire() {
        let json = serde_json::json!({
            "schema_version": 1,
            "pagination": "paged",
            "sections": [
                { "id": "sec_aaaaaaaa", "title": "One", "description": null, "fields": [] },
                { "id": "sec_bbbbbbbb", "title": "Two", "description": null,
                  "continues_page": true, "fields": [] }
            ]
        });

        let schema: FormSchema = serde_json::from_value(json).unwrap();
        assert!(matches!(schema.pagination, Pagination::Paged));
        assert!(!schema.sections[0].continues_page);
        assert!(schema.sections[1].continues_page);

        let out = serde_json::to_value(&schema).unwrap();
        assert_eq!(out["pagination"], "paged");
        // False is absent, which is what makes `continues_page?` honest in
        // TypeScript and keeps a paginated document diff-clean.
        assert!(out["sections"][0].get("continues_page").is_none());
        assert_eq!(out["sections"][1]["continues_page"], true);
    }
}
