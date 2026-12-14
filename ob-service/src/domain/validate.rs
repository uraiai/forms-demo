// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Two levels of validation, because a builder and a published form need
//! different rules.
//!
//! * [`validate_structure`] runs on every draft save. It only checks what must
//!   hold for the document to be *coherent* -- id formats and uniqueness. A
//!   half-built form with an empty label must still save, or the builder is
//!   unusable.
//! * [`validate_publishable`] additionally enforces what must hold for a form to
//!   be *answerable*. Skipping these would let a broken form reach participants.

use std::collections::HashSet;

use serde::Serialize;
use ts_rs::TS;

use super::logic;
use super::schema::{CURRENT_SCHEMA_VERSION, Field, FieldKind, FormSchema};

/// A single problem, addressed by a JSON-Pointer-ish path so the builder can
/// highlight the offending field rather than showing a bare message.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "schema.ts")]
pub struct SchemaIssue {
    pub path: String,
    pub message: String,
}

impl SchemaIssue {
    pub fn new(path: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            message: message.into(),
        }
    }
}

const ID_MAX: usize = 40;

/// Ids are opaque and client-generated (`sec_`/`fld_`/`opt_` + random suffix).
/// We validate the shape rather than mint them, so adding a field costs no
/// server round-trip; uniqueness is checked across the whole document below.
fn check_id(kind: &str, prefix: &str, id: &str, path: &str, out: &mut Vec<SchemaIssue>) {
    let Some(suffix) = id.strip_prefix(prefix) else {
        out.push(SchemaIssue::new(
            path,
            format!("{kind} id must start with `{prefix}`"),
        ));
        return;
    };

    let ok = (8..=ID_MAX - prefix.len()).contains(&suffix.len())
        && suffix
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');

    if !ok {
        out.push(SchemaIssue::new(
            path,
            format!(
                "{kind} id must be 8-{} url-safe characters after `{prefix}`",
                ID_MAX - prefix.len()
            ),
        ));
    }
}

/// An author-chosen name must be a CEL identifier, or an expression naming it
/// cannot even parse. It may not look like a generated id either, or
/// `answers.fld_...` would be ambiguous between a key and an id.
fn check_key(key: &str, path: &str, out: &mut Vec<SchemaIssue>) {
    let shape_ok = !key.is_empty()
        && key
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');

    if !shape_ok {
        out.push(SchemaIssue::new(
            path,
            "a name must start with a letter and use only letters, numbers and _",
        ));
        return;
    }

    if ["fld_", "sec_", "opt_", "rul_"]
        .iter()
        .any(|p| key.starts_with(p))
    {
        out.push(SchemaIssue::new(
            path,
            "a name may not start with `fld_`, `sec_`, `opt_` or `rul_`",
        ));
        return;
    }

    // `has`, `true` and friends would parse as something else entirely.
    if [
        "true", "false", "null", "in", "has", "as", "const", "for", "if", "else",
    ]
    .contains(&key)
    {
        out.push(SchemaIssue::new(
            path,
            format!("`{key}` is a reserved word"),
        ));
    }
}

/// Coherence only. Safe to run on every autosave of a half-finished form.
pub fn validate_structure(schema: &FormSchema) -> Vec<SchemaIssue> {
    let mut issues = Vec::new();

    if schema.schema_version != CURRENT_SCHEMA_VERSION {
        issues.push(SchemaIssue::new(
            "/schema_version",
            format!(
                "unsupported schema_version {} (expected {CURRENT_SCHEMA_VERSION})",
                schema.schema_version
            ),
        ));
    }

    // Ids must be unique across the *whole* document, not just within a parent:
    // answers, attachments and analytics all key off a bare field id.
    let mut section_ids = HashSet::new();
    // Keys share this namespace with ids, because an expression resolves
    // `answers.x` against either and must not be ambiguous.
    let mut field_ids = HashSet::new();

    for (s, section) in schema.sections.iter().enumerate() {
        let spath = format!("/sections/{s}");
        check_id("section", "sec_", &section.id, &spath, &mut issues);
        if !section_ids.insert(section.id.as_str()) {
            issues.push(SchemaIssue::new(&spath, "duplicate section id"));
        }

        for (f, field) in section.fields.iter().enumerate() {
            let fpath = format!("{spath}/fields/{f}");
            check_id("field", "fld_", &field.id, &fpath, &mut issues);
            if !field_ids.insert(field.id.as_str()) {
                issues.push(SchemaIssue::new(&fpath, "duplicate field id"));
            }

            if let Some(key) = field.key.as_deref() {
                check_key(key, &format!("{fpath}/key"), &mut issues);
                if !field_ids.insert(key) {
                    issues.push(SchemaIssue::new(
                        format!("{fpath}/key"),
                        "another question already uses this name",
                    ));
                }
            }

            if let Some(options) = field.kind.options() {
                let mut option_ids = HashSet::new();
                for (o, choice) in options.iter().enumerate() {
                    let opath = format!("{fpath}/options/{o}");
                    check_id("option", "opt_", &choice.id, &opath, &mut issues);
                    if !option_ids.insert(choice.id.as_str()) {
                        issues.push(SchemaIssue::new(&opath, "duplicate option id within field"));
                    }
                    // Only unique within the field: two selects will both want
                    // `yes`, and an option is always read through its field.
                    if let Some(key) = choice.key.as_deref() {
                        check_key(key, &format!("{opath}/key"), &mut issues);
                        if !option_ids.insert(key) {
                            issues.push(SchemaIssue::new(
                                format!("{opath}/key"),
                                "another option in this question already uses this name",
                            ));
                        }
                    }
                }
            }
        }
    }

    issues
}

/// Everything in [`validate_structure`], plus the rules that make a form
/// answerable.
pub fn validate_publishable(schema: &FormSchema) -> Vec<SchemaIssue> {
    let mut issues = validate_structure(schema);

    // A question, not merely a field: a form of nothing but text blocks has
    // nothing to submit.
    if !logic::fields(schema).any(|f| f.kind.is_question()) {
        issues.push(SchemaIssue::new(
            "/sections",
            "a form needs at least one field",
        ));
    }

    for (s, section) in schema.sections.iter().enumerate() {
        let spath = format!("/sections/{s}");
        if section.title.trim().is_empty() {
            issues.push(SchemaIssue::new(
                format!("{spath}/title"),
                "section title is required",
            ));
        }

        for (f, field) in section.fields.iter().enumerate() {
            let fpath = format!("{spath}/fields/{f}");
            if !field.kind.is_question() {
                check_text_block(field, &fpath, &mut issues);
                continue;
            }
            if field.label.trim().is_empty() {
                issues.push(SchemaIssue::new(
                    format!("{fpath}/label"),
                    "field label is required",
                ));
            }

            if let Some(options) = field.kind.options() {
                if options.is_empty() {
                    issues.push(SchemaIssue::new(
                        format!("{fpath}/options"),
                        "a choice field needs at least one option",
                    ));
                }
                for (o, choice) in options.iter().enumerate() {
                    if choice.label.trim().is_empty() {
                        issues.push(SchemaIssue::new(
                            format!("{fpath}/options/{o}/label"),
                            "option label is required",
                        ));
                    }
                }
            }

            check_bounds(&field.kind, &fpath, &mut issues);
        }
    }

    check_expressions(schema, &mut issues);

    issues
}

/// Everything about the conditional logic that must hold before participants
/// see it. Deliberately *not* in `validate_structure`: a half-typed expression
/// must still autosave, or the builder fights you on every keystroke.
fn check_expressions(schema: &FormSchema, issues: &mut Vec<SchemaIssue>) {
    let known = logic::known_names(schema);

    for (path, source) in logic::expressions(schema) {
        match logic::check(schema, source, &known) {
            Err(logic::ExprProblem::Malformed(why)) => {
                issues.push(SchemaIssue::new(
                    &path,
                    format!("cannot read this condition: {why}"),
                ));
                continue;
            }
            Err(logic::ExprProblem::UnknownReference(name)) => {
                issues.push(SchemaIssue::new(
                    &path,
                    format!("`{name}` is not a question in this form"),
                ));
                continue;
            }
            Err(logic::ExprProblem::NotBoolean) => {
                issues.push(SchemaIssue::new(
                    &path,
                    "a condition has to be a yes/no question -- this one is not",
                ));
                continue;
            }
            Ok(_) => {}
        }

        // A literal compared against a select must name one of its options.
        // Without this a typo makes the condition silently never fire, which is
        // indistinguishable from the logic simply not working.
        for (name, literal) in logic::select_literals(source) {
            let Some(field) = logic::fields(schema).find(|f| logic::name_of(f) == name) else {
                continue;
            };
            let names = logic::option_names(field);
            if !names.is_empty() && !names.contains(&literal) {
                issues.push(SchemaIssue::new(
                    &path,
                    format!("`{literal}` is not an option of `{name}`"),
                ));
            }
        }
    }

    // A question that gates itself can never be answered: it stays hidden until
    // somebody answers it, and it cannot be answered while hidden.
    for id in logic::self_gating(schema) {
        if let Some(path) = field_path(schema, &id) {
            issues.push(SchemaIssue::new(
                format!("{path}/visible_if"),
                "this condition depends on this question's own answer, so it could never be shown",
            ));
        }
    }
}

fn field_path(schema: &FormSchema, field_id: &str) -> Option<String> {
    schema.sections.iter().enumerate().find_map(|(s, section)| {
        section
            .fields
            .iter()
            .position(|f| f.id == field_id)
            .map(|f| format!("/sections/{s}/fields/{f}"))
    })
}

/// A text block is read, not answered. Its label is never shown, so it is not
/// required; what is required is something to read. The rest are the settings
/// that only mean something for an answer, refused rather than ignored so a
/// document saying "required" never publishes as a form that is not.
fn check_text_block(field: &Field, path: &str, out: &mut Vec<SchemaIssue>) {
    if let FieldKind::TextBlock { body } = &field.kind
        && body.trim().is_empty()
    {
        out.push(SchemaIssue::new(format!("{path}/body"), "a text block needs some text"));
    }
    if field.required || field.required_if.is_some() {
        out.push(SchemaIssue::new(
            format!("{path}/required"),
            "a text block asks nothing, so it cannot be required",
        ));
    }
    if field.key.is_some() {
        out.push(SchemaIssue::new(
            format!("{path}/key"),
            "a text block has no answer for a condition to name",
        ));
    }
}

fn check_bounds(kind: &FieldKind, path: &str, out: &mut Vec<SchemaIssue>) {
    match kind {
        FieldKind::Number { min, max, .. } => {
            if let (Some(min), Some(max)) = (min, max)
                && min > max
            {
                out.push(SchemaIssue::new(path, "minimum is greater than maximum"));
            }
        }
        FieldKind::Date { min, max } => {
            if let (Some(min), Some(max)) = (min, max)
                && min > max
            {
                out.push(SchemaIssue::new(path, "earliest date is after latest date"));
            }
        }
        FieldKind::MultiSelect {
            options,
            min_selected,
            max_selected,
        } => {
            if let (Some(min), Some(max)) = (min_selected, max_selected)
                && min > max
            {
                out.push(SchemaIssue::new(path, "minimum selections exceeds maximum"));
            }
            if let Some(min) = min_selected
                && *min as usize > options.len()
            {
                out.push(SchemaIssue::new(
                    path,
                    "minimum selections exceeds the number of options",
                ));
            }
        }
        FieldKind::ShortText { max_length } | FieldKind::LongText { max_length } => {
            if *max_length == Some(0) {
                out.push(SchemaIssue::new(
                    path,
                    "maximum length must be greater than zero",
                ));
            }
        }
        FieldKind::File { max_files, .. } => {
            if *max_files == 0 {
                out.push(SchemaIssue::new(
                    path,
                    "a file field must allow at least one file",
                ));
            }
        }
        FieldKind::Email {}
        | FieldKind::Checkbox {}
        | FieldKind::SingleSelect { .. }
        | FieldKind::TextBlock { .. } => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schema::{Choice, Field, Pagination, Section};

    fn field(id: &str, label: &str, kind: FieldKind) -> Field {
        Field {
            id: id.into(),
            key: None,
            label: label.into(),
            help: None,
            required: false,
            visible_if: None,
            required_if: None,
            kind,
        }
    }

    fn schema(fields: Vec<Field>) -> FormSchema {
        FormSchema {
            schema_version: CURRENT_SCHEMA_VERSION,
            pagination: Pagination::Single,
            rules: Vec::new(),
            sections: vec![Section {
                id: "sec_aaaaaaaa".into(),
                title: "Details".into(),
                description: None,
                visible_if: None,
                continues_page: false,
                fields,
            }],
        }
    }

    fn messages(issues: &[SchemaIssue]) -> Vec<String> {
        issues.iter().map(|i| i.message.clone()).collect()
    }

    #[test]
    fn a_half_built_form_still_saves_as_a_draft() {
        // Empty label, empty option list: not publishable, but must not block autosave.
        let s = schema(vec![field(
            "fld_bbbbbbbb",
            "",
            FieldKind::SingleSelect { options: vec![] },
        )]);
        assert!(validate_structure(&s).is_empty());
        assert!(!validate_publishable(&s).is_empty());
    }

    #[test]
    fn publish_requires_labels_and_options() {
        let s = schema(vec![field(
            "fld_bbbbbbbb",
            "  ",
            FieldKind::SingleSelect { options: vec![] },
        )]);
        let msgs = messages(&validate_publishable(&s));
        assert!(
            msgs.iter().any(|m| m == "field label is required"),
            "{msgs:?}"
        );
        assert!(
            msgs.iter()
                .any(|m| m == "a choice field needs at least one option"),
            "{msgs:?}"
        );
    }

    #[test]
    fn duplicate_field_ids_are_rejected_across_sections() {
        let mut s = schema(vec![field("fld_bbbbbbbb", "One", FieldKind::Email {})]);
        s.sections.push(Section {
            id: "sec_cccccccc".into(),
            title: "More".into(),
            description: None,
            visible_if: None,
            continues_page: false,
            // Same field id in a different section: answers key off the bare id,
            // so this must not be allowed.
            fields: vec![field("fld_bbbbbbbb", "Two", FieldKind::Email {})],
        });
        assert!(
            messages(&validate_structure(&s))
                .iter()
                .any(|m| m == "duplicate field id")
        );
    }

    #[test]
    fn ids_must_carry_their_prefix_and_be_long_enough() {
        let s = schema(vec![field("bare_id", "One", FieldKind::Email {})]);
        assert!(
            messages(&validate_structure(&s))
                .iter()
                .any(|m| m.contains("must start with `fld_`"))
        );

        let s = schema(vec![field("fld_short", "One", FieldKind::Email {})]);
        assert!(
            messages(&validate_structure(&s))
                .iter()
                .any(|m| m.contains("url-safe characters"))
        );
    }

    #[test]
    fn inverted_bounds_are_caught_at_publish() {
        let s = schema(vec![field(
            "fld_bbbbbbbb",
            "Age",
            FieldKind::Number {
                min: Some(10.0),
                max: Some(5.0),
                integer: true,
            },
        )]);
        assert!(
            messages(&validate_publishable(&s))
                .iter()
                .any(|m| m == "minimum is greater than maximum")
        );
    }

    #[test]
    fn min_selected_cannot_exceed_the_option_count() {
        let s = schema(vec![field(
            "fld_bbbbbbbb",
            "Pick",
            FieldKind::MultiSelect {
                options: vec![Choice {
                    id: "opt_aaaaaaaa".into(),
                    key: None,
                    label: "A".into(),
                }],
                min_selected: Some(2),
                max_selected: None,
            },
        )]);
        assert!(
            messages(&validate_publishable(&s))
                .iter()
                .any(|m| m == "minimum selections exceeds the number of options")
        );
    }

    #[test]
    fn a_wholly_empty_form_is_not_publishable() {
        let s = schema(vec![]);
        assert!(
            messages(&validate_publishable(&s))
                .iter()
                .any(|m| m == "a form needs at least one field")
        );
    }

    #[test]
    fn a_valid_form_publishes_clean() {
        let s = schema(vec![
            field(
                "fld_bbbbbbbb",
                "Name",
                FieldKind::ShortText {
                    max_length: Some(80),
                },
            ),
            field(
                "fld_cccccccc",
                "Size",
                FieldKind::SingleSelect {
                    options: vec![Choice {
                        id: "opt_dddddddd".into(),
                        key: None,
                        label: "M".into(),
                    }],
                },
            ),
        ]);
        assert!(
            validate_publishable(&s).is_empty(),
            "{:?}",
            validate_publishable(&s)
        );
    }

    // --- conditional logic ---------------------------------------------------

    fn gated(id: &str, expr: &str) -> Field {
        let mut f = field(id, "Q", FieldKind::Email {});
        f.visible_if = Some(expr.into());
        f
    }

    #[test]
    fn a_condition_naming_a_question_that_does_not_exist_blocks_publishing() {
        let s = schema(vec![gated("fld_aaaaaaaa", r#"answers.ghost == "x""#)]);
        let issues = validate_publishable(&s);
        assert!(
            issues
                .iter()
                .any(|i| i.message.contains("`ghost` is not a question")),
            "{issues:?}"
        );
    }

    #[test]
    fn a_half_typed_condition_still_saves_as_a_draft() {
        // The builder autosaves on every keystroke; blocking here would make it
        // unusable while an expression is being written.
        let s = schema(vec![gated("fld_aaaaaaaa", "answers.x >=")]);
        assert!(validate_structure(&s).is_empty());
        assert!(!validate_publishable(&s).is_empty());
    }

    #[test]
    fn a_typo_in_an_option_name_blocks_publishing() {
        let mut select = field(
            "fld_aaaaaaaa",
            "Role",
            FieldKind::SingleSelect {
                options: vec![Choice {
                    id: "opt_aaaaaaaa".into(),
                    key: Some("engineer".into()),
                    label: "Engineer".into(),
                }],
            },
        );
        select.key = Some("role".into());

        let s = schema(vec![
            select,
            gated("fld_bbbbbbbb", r#"answers.role == "enginer""#),
        ]);
        let issues = validate_publishable(&s);
        assert!(
            issues
                .iter()
                .any(|i| i.message.contains("not an option of `role`")),
            "a misspelled option would otherwise never fire: {issues:?}"
        );
    }

    #[test]
    fn a_correct_option_name_publishes() {
        let mut select = field(
            "fld_aaaaaaaa",
            "Role",
            FieldKind::SingleSelect {
                options: vec![Choice {
                    id: "opt_aaaaaaaa".into(),
                    key: Some("engineer".into()),
                    label: "Engineer".into(),
                }],
            },
        );
        select.key = Some("role".into());

        let s = schema(vec![
            select,
            gated("fld_bbbbbbbb", r#"answers.role == "engineer""#),
        ]);
        assert!(
            validate_publishable(&s).is_empty(),
            "{:?}",
            validate_publishable(&s)
        );
    }

    #[test]
    fn a_question_that_gates_itself_blocks_publishing() {
        let mut f = field(
            "fld_aaaaaaaa",
            "Q",
            FieldKind::ShortText { max_length: None },
        );
        f.key = Some("me".into());
        f.visible_if = Some(r#"answers.me == "x""#.into());

        let issues = validate_publishable(&schema(vec![f]));
        assert!(
            issues
                .iter()
                .any(|i| i.message.contains("could never be shown")),
            "{issues:?}"
        );
    }

    #[test]
    fn a_key_that_collides_with_another_questions_id_is_rejected() {
        let mut a = field("fld_aaaaaaaa", "A", FieldKind::Email {});
        a.key = Some("fld_bbbbbbbb".into());
        let issues = validate_structure(&schema(vec![a]));
        // Caught by the `fld_` prefix rule before ambiguity is even possible.
        assert!(
            issues.iter().any(|i| i.path.ends_with("/key")),
            "{issues:?}"
        );
    }

    #[test]
    fn a_key_that_is_not_an_identifier_is_rejected() {
        let mut a = field("fld_aaaaaaaa", "A", FieldKind::Email {});
        a.key = Some("head-count".into());
        assert!(!validate_structure(&schema(vec![a])).is_empty());
    }

    #[test]
    fn two_questions_may_not_share_a_key() {
        let mut a = field("fld_aaaaaaaa", "A", FieldKind::Email {});
        a.key = Some("shared".into());
        let mut b = field("fld_bbbbbbbb", "B", FieldKind::Email {});
        b.key = Some("shared".into());

        let issues = validate_structure(&schema(vec![a, b]));
        assert!(
            issues
                .iter()
                .any(|i| i.message.contains("already uses this name")),
            "{issues:?}"
        );
    }

    #[test]
    fn two_options_in_different_questions_may_share_a_key() {
        let mk = |fid: &str, oid: &str| {
            field(
                fid,
                "Q",
                FieldKind::SingleSelect {
                    options: vec![Choice {
                        id: oid.into(),
                        key: Some("yes".into()),
                        label: "Yes".into(),
                    }],
                },
            )
        };
        let s = schema(vec![
            mk("fld_aaaaaaaa", "opt_aaaaaaaa"),
            mk("fld_bbbbbbbb", "opt_bbbbbbbb"),
        ]);
        assert!(
            validate_structure(&s).is_empty(),
            "two selects both want `yes`"
        );
    }

    // --- text blocks ---------------------------------------------------------

    fn text(id: &str, body: &str) -> Field {
        // No label: a text block's label is never shown, so none is needed.
        field(id, "", FieldKind::TextBlock { body: body.into() })
    }

    #[test]
    fn a_text_block_publishes_without_a_label() {
        let s = schema(vec![
            text("fld_aaaaaaaa", "Read this **first**."),
            field("fld_bbbbbbbb", "Email", FieldKind::Email {}),
        ]);
        assert!(
            validate_publishable(&s).is_empty(),
            "{:?}",
            validate_publishable(&s)
        );
    }

    #[test]
    fn an_empty_text_block_blocks_publishing() {
        let s = schema(vec![
            text("fld_aaaaaaaa", "   "),
            field("fld_bbbbbbbb", "Email", FieldKind::Email {}),
        ]);
        assert_eq!(messages(&validate_publishable(&s)), ["a text block needs some text"]);
        assert!(validate_structure(&s).is_empty(), "a half-written one still saves");
    }

    #[test]
    fn a_text_block_cannot_be_required_or_named() {
        let mut t = text("fld_aaaaaaaa", "Hello");
        t.required = true;
        t.key = Some("intro".into());
        let s = schema(vec![t, field("fld_bbbbbbbb", "Email", FieldKind::Email {})]);
        let got = messages(&validate_publishable(&s));
        assert!(got.iter().any(|m| m.contains("cannot be required")), "{got:?}");
        assert!(got.iter().any(|m| m.contains("no answer")), "{got:?}");
    }

    #[test]
    fn a_form_of_only_text_blocks_is_not_publishable() {
        let s = schema(vec![text("fld_aaaaaaaa", "Hello")]);
        assert!(
            messages(&validate_publishable(&s)).contains(&"a form needs at least one field".to_string())
        );
    }

    #[test]
    fn a_condition_cannot_read_a_text_block() {
        let s = schema(vec![
            text("fld_aaaaaaaa", "Hello"),
            gated("fld_bbbbbbbb", "answers.fld_aaaaaaaa == \"x\""),
        ]);
        let got = messages(&validate_publishable(&s));
        assert!(got.iter().any(|m| m.contains("is not a question")), "{got:?}");
    }

    #[test]
    fn a_text_block_may_itself_be_conditional() {
        let mut t = text("fld_bbbbbbbb", "Only for engineers.");
        t.visible_if = Some("answers.fld_aaaaaaaa == \"x\"".into());
        let s = schema(vec![
            field("fld_aaaaaaaa", "Role", FieldKind::ShortText { max_length: None }),
            t,
        ]);
        assert!(
            validate_publishable(&s).is_empty(),
            "{:?}",
            validate_publishable(&s)
        );
    }
}
