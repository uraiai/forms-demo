// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Rendering a response to Markdown, for the knowledge collection.
//!
//! The chat beside a response reads this document. It is what makes the feature
//! useful on the majority of responses, which have no attachment at all -- the
//! files are the visible half, and the answers are the half that is always
//! there.
//!
//! Pure, like the rest of `domain`: the repository fetches the rows and this
//! decides what the document says, so the awkward parts -- three answer states,
//! a participant who typed a heading -- are testable without a database or a
//! Urai account.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Utc};
use uuid::Uuid;

use super::answer::AnswerMap;
use super::responses::{VersionField, render_cell};

/// Everything the document says, gathered by the caller.
pub struct ResponseDoc<'a> {
    pub form_title: &'a str,
    pub email: &'a str,
    pub version: i32,
    pub submitted_at: Option<DateTime<Utc>>,
    /// That respondent's own version's fields, in the order they were presented.
    pub fields: &'a [VersionField],
    pub answers: &'a AnswerMap,
    /// Field ids conditional logic never asked for. Distinct from a skip, and
    /// the distinction has to survive into the document -- see below.
    pub hidden: &'a BTreeSet<String>,
    /// Attachment id to filename, so a file answer reads as a name.
    pub files: &'a BTreeMap<Uuid, String>,
}

/// The document Urai indexes.
///
/// Three answer states, kept apart exactly as they are everywhere else in this
/// system: answered, skipped, and never asked. Flattening "not asked" into
/// blank would let the chat report drop-off that logic prevented -- it would
/// say somebody declined to answer a question they were never shown.
pub fn render(doc: &ResponseDoc<'_>) -> String {
    let mut out = String::new();

    out.push_str(&format!("# {} — {}\n\n", doc.form_title, doc.email));
    match doc.submitted_at {
        Some(at) => out.push_str(&format!("Submitted {}. ", at.format("%Y-%m-%d %H:%M UTC"))),
        None => out.push_str("Not submitted. "),
    }
    out.push_str(&format!("Version {}.\n\n", doc.version));

    for field in doc.fields {
        let label = escape(&field.label);

        if doc.hidden.contains(&field.field_id) {
            out.push_str(&format!("**{label}**: _not asked_\n\n"));
            continue;
        }

        let Some(answer) = doc.answers.get(&field.field_id) else {
            out.push_str(&format!("**{label}**: _skipped_\n\n"));
            continue;
        };

        // One resolution rule for the whole system: the same function the CSV
        // export and the responses table use, so a select reads as its label
        // here too, and against the option list *this* respondent was offered.
        let value = render_cell(answer, &field.options, doc.files);
        if value.trim().is_empty() {
            out.push_str(&format!("**{label}**: _skipped_\n\n"));
        } else if value.contains('\n') {
            // A long answer is a paragraph of its own. Inlining it after the
            // label would put the second line outside the label's context, and
            // a passage split there loses the question it answers.
            out.push_str(&format!("**{label}**:\n\n{}\n\n", escape(&value)));
        } else {
            out.push_str(&format!("**{label}**: {}\n\n", escape(&value)));
        }
    }

    out
}

/// Neutralises the Markdown a participant can type.
///
/// A leading `#` becomes a heading, and Urai's passage splitter reads headings
/// as the `section` it cites -- so an answer beginning "# Terms" would invent a
/// section of the document and label somebody else's passage with it. The same
/// goes for `>`, which swallows the lines after it into a quote.
///
/// This is not a defence against prompt injection in an answer; nothing here
/// is. It keeps the *document's own* structure trustworthy, which is a smaller
/// and achievable thing.
fn escape(value: &str) -> String {
    value
        .lines()
        .map(|line| {
            let trimmed = line.trim_start();
            if trimmed.starts_with('#') || trimmed.starts_with('>') {
                format!("\\{line}")
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The collection's name, which must be unique in the Urai organization.
///
/// One per **form**. Urai rejects a duplicate name with `collection_exists` and
/// a name it cannot slug with `invalid_name`, and a form title carries neither
/// on its own -- two forms can share a title, and a form can be called "***".
/// The form id closes both.
pub fn collection_name(form_title: &str, form_id: Uuid) -> String {
    let short = &form_id.to_string()[..8];
    // Long titles are trimmed rather than truncating the part that makes the
    // name unique.
    let title: String = form_title.chars().take(60).collect();
    format!("{} ({short})", title.trim())
}

/// What a person reading Urai's own Knowledge page needs to tell one of these
/// collections from another, and what a cleanup script needs to find one whose
/// form is gone.
pub fn collection_description(clerk_org_id: &str, form_id: Uuid) -> String {
    format!("Onboarding responses · org {clerk_org_id} · form {form_id}")
}

/// The folder one response's documents are filed in, inside its form's
/// collection.
///
/// The submission id and nothing else. It is unguessable, it is stable for the
/// life of the response, and it is what the agent passes as `path` to confine a
/// search to this person -- so it must not carry an email or a name that a
/// second response could collide with or that a screenshot would leak.
///
/// **This is a scope, not a boundary.** A chat thread's only hard limit is the
/// set of collections mounted on it, and that is now the whole form. `path`
/// narrows a search because the model chose to pass it.
pub fn folder(submission_id: Uuid) -> String {
    submission_id.to_string()
}

/// Tags carried by every document we push.
///
/// Filterable in the Knowledge search API, which is what a future "search every
/// response to this form" uses without mounting three hundred collection ids.
pub fn tags(
    clerk_org_id: &str,
    form_id: Uuid,
    submission_id: Uuid,
    field_id: Option<&str>,
) -> Vec<String> {
    let mut tags = vec![
        "ob".to_string(),
        format!("org:{clerk_org_id}"),
        format!("form:{form_id}"),
        format!("submission:{submission_id}"),
    ];
    if let Some(field_id) = field_id {
        tags.push(format!("field:{field_id}"));
    }
    tags
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::answer::Answer;
    use crate::domain::schema::Choice;

    fn field(id: &str, label: &str, kind: &str) -> VersionField {
        VersionField {
            form_version_id: Uuid::nil(),
            version: 3,
            field_id: id.to_string(),
            label: label.to_string(),
            field_type: kind.to_string(),
            required: false,
            section_position: 0,
            field_position: 0,
            options: Vec::new(),
        }
    }

    fn doc<'a>(
        fields: &'a [VersionField],
        answers: &'a AnswerMap,
        hidden: &'a BTreeSet<String>,
        files: &'a BTreeMap<Uuid, String>,
    ) -> ResponseDoc<'a> {
        ResponseDoc {
            form_title: "Contractor intake",
            email: "ada@example.com",
            version: 3,
            submitted_at: None,
            fields,
            answers,
            hidden,
            files,
        }
    }

    /// The whole point of the renderer: a question nobody was asked must not
    /// read as one somebody declined.
    #[test]
    fn keeps_answered_skipped_and_not_asked_apart() {
        let fields = vec![
            field("f1", "Legal name", "short_text"),
            field("f2", "Notes", "long_text"),
            field("f3", "Subcontractors", "short_text"),
        ];
        let mut answers = AnswerMap::new();
        answers.insert(
            "f1".into(),
            Answer::ShortText {
                value: "Ada Lovelace".into(),
            },
        );
        let hidden = BTreeSet::from(["f3".to_string()]);
        let files = BTreeMap::new();

        let out = render(&doc(&fields, &answers, &hidden, &files));

        assert!(out.contains("**Legal name**: Ada Lovelace"));
        assert!(out.contains("**Notes**: _skipped_"));
        assert!(out.contains("**Subcontractors**: _not asked_"));
    }

    /// A blank answer is a skip, the same rule `Answer::is_blank` applies
    /// everywhere else. Whitespace must not read as content.
    #[test]
    fn whitespace_is_a_skip() {
        let fields = vec![field("f1", "Notes", "short_text")];
        let mut answers = AnswerMap::new();
        answers.insert(
            "f1".into(),
            Answer::ShortText {
                value: "   ".into(),
            },
        );

        let out = render(&doc(&fields, &answers, &BTreeSet::new(), &BTreeMap::new()));
        assert!(out.contains("**Notes**: _skipped_"));
    }

    #[test]
    fn resolves_options_and_filenames_rather_than_ids() {
        let mut select = field("f1", "Target country", "single_select");
        select.options = vec![Choice {
            id: "opt_ca".into(),
            label: "Canada".into(),
            key: None,
        }];
        let file_field = field("f2", "Your CV", "file");
        let fields = vec![select, file_field];

        let attachment = Uuid::new_v4();
        let mut answers = AnswerMap::new();
        answers.insert(
            "f1".into(),
            Answer::SingleSelect {
                value: "opt_ca".into(),
            },
        );
        answers.insert(
            "f2".into(),
            Answer::File {
                value: vec![attachment],
            },
        );
        let files = BTreeMap::from([(attachment, "cv.pdf".to_string())]);

        let out = render(&doc(&fields, &answers, &BTreeSet::new(), &files));

        assert!(out.contains("**Target country**: Canada"));
        assert!(!out.contains("opt_ca"));
        assert!(out.contains("**Your CV**: cv.pdf"));
    }

    /// A multi-line answer becomes its own paragraph, so a passage split after
    /// the first line still sits under the question it answers.
    #[test]
    fn a_long_answer_is_its_own_paragraph() {
        let fields = vec![field("f1", "Notes", "long_text")];
        let mut answers = AnswerMap::new();
        answers.insert(
            "f1".into(),
            Answer::LongText {
                value: "First line.\nSecond line.".into(),
            },
        );

        let out = render(&doc(&fields, &answers, &BTreeSet::new(), &BTreeMap::new()));
        assert!(out.contains("**Notes**:\n\nFirst line.\nSecond line."));
    }

    /// A participant who types a heading must not get one: Urai cites headings
    /// as the section a passage came from.
    #[test]
    fn neutralises_markdown_structure_in_an_answer() {
        let fields = vec![field("f1", "Notes", "long_text")];
        let mut answers = AnswerMap::new();
        answers.insert(
            "f1".into(),
            Answer::LongText {
                value: "# Terms\n> quoted\nplain".into(),
            },
        );

        let out = render(&doc(&fields, &answers, &BTreeSet::new(), &BTreeMap::new()));
        assert!(out.contains("\\# Terms"));
        assert!(out.contains("\\> quoted"));
        assert!(out.contains("\nplain"));
    }

    /// Two forms may share a title, so the title alone would collide and Urai
    /// would answer `collection_exists`.
    #[test]
    fn a_collection_name_is_unique_per_form() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        assert_ne!(collection_name("Intake", a), collection_name("Intake", b));
    }

    /// Urai cannot slug a name with no letters or digits, and long titles must
    /// not push the unique part off the end.
    #[test]
    fn a_collection_name_survives_an_awkward_title() {
        let id = Uuid::new_v4();
        let name = collection_name(&"x".repeat(500), id);
        assert!(name.contains(&id.to_string()[..8]));

        let name = collection_name("***", id);
        assert!(name.chars().any(|c| c.is_alphanumeric()));
    }

    /// The folder is the submission id and nothing else. An email here would
    /// put somebody's address in every `path` argument the model writes, and
    /// two responses from one person would still need the id to tell them
    /// apart -- so the id does the whole job on its own.
    #[test]
    fn a_folder_is_the_submission_id_alone() {
        let id = Uuid::new_v4();
        assert_eq!(folder(id), id.to_string());
        assert!(!folder(id).contains('@'));
        // One segment: a `/` would nest it under a folder we never made.
        assert!(!folder(id).contains('/'));
    }
}
