// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! A participant's answers.
//!
//! Stored whole as jsonb on `submissions.answers` while a draft is in progress,
//! then exploded into `submission_answers` rows at submit. Tagged by type in
//! both directions, mirroring [`FieldKind`], so a stored draft can always be
//! read back and checked against the version it was served.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use super::logic::Evaluation;
use super::schema::{FieldKind, FormSchema};
use super::validate::SchemaIssue;

/// Keyed by field id. A question with no answer has **no key** -- a skip is an
/// absence, not a null.
pub type AnswerMap = BTreeMap<String, Answer>;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(
    export,
    export_to = "schema.ts",
    tag = "type",
    rename_all = "snake_case"
)]
pub enum Answer {
    ShortText {
        value: String,
    },
    LongText {
        value: String,
    },
    Email {
        value: String,
    },
    Number {
        value: f64,
    },
    Date {
        value: chrono::NaiveDate,
    },
    Checkbox {
        value: bool,
    },
    /// Option **id**, never the label -- renaming an option must not orphan
    /// answers already submitted against it.
    SingleSelect {
        value: String,
    },
    MultiSelect {
        value: Vec<String>,
    },
    File {
        value: Vec<Uuid>,
    },
}

impl Answer {
    pub fn type_name(&self) -> &'static str {
        match self {
            Self::ShortText { .. } => "short_text",
            Self::LongText { .. } => "long_text",
            Self::Email { .. } => "email",
            Self::Number { .. } => "number",
            Self::Date { .. } => "date",
            Self::Checkbox { .. } => "checkbox",
            Self::SingleSelect { .. } => "single_select",
            Self::MultiSelect { .. } => "multi_select",
            Self::File { .. } => "file",
        }
    }

    /// True when the participant left this blank. An empty string or empty list
    /// counts as unanswered, so a required field cannot be satisfied by
    /// whitespace.
    ///
    /// Public because the team-side view of a *draft* has to apply the same rule
    /// the explode does, or a half-typed space would show as an answer there and
    /// as a skip everywhere else.
    pub fn is_blank(&self) -> bool {
        match self {
            Self::ShortText { value } | Self::LongText { value } | Self::Email { value } => {
                value.trim().is_empty()
            }
            Self::SingleSelect { value } => value.trim().is_empty(),
            Self::MultiSelect { value } => value.is_empty(),
            Self::File { value } => value.is_empty(),
            // A false checkbox is an answer, not a blank.
            Self::Checkbox { .. } | Self::Number { .. } | Self::Date { .. } => false,
        }
    }
}

/// Checks answers against the schema version the participant was served.
///
/// `require_complete` is false on autosave (a half-filled draft must save) and
/// true on submit, which is where `required` starts to bite.
///
/// `logic` carries what conditional logic decided. It affects exactly three
/// things — whether `required` applies, whether the value is range-checked, and
/// (in [`explode`]) whether the answer is stored — and **never whether an
/// answer is accepted**. An answer to a hidden question is kept: rejecting it
/// would 422 the autosave the moment somebody answers a question and then
/// hides it, and the participant page renders that as "we will retry as you
/// type", a promise it cannot keep. It would also fail a legitimate submit,
/// because the client's view of visibility is up to one debounce stale.
pub fn validate(
    schema: &FormSchema,
    answers: &AnswerMap,
    require_complete: bool,
    logic: &Evaluation,
) -> Vec<SchemaIssue> {
    let mut issues = Vec::new();
    let mut known = std::collections::HashSet::new();

    for section in &schema.sections {
        for field in &section.fields {
            known.insert(field.id.as_str());
            let path = format!("/{}", field.id);

            if logic.is_hidden(&field.id) {
                // Not asked, so nothing to require and nothing to range-check.
                // The answer, if any, stays in the draft and is dropped by
                // `explode`.
                continue;
            }
            let required = field.required || logic.required.contains(&field.id);

            match answers.get(&field.id) {
                None => {
                    if require_complete && required {
                        issues.push(SchemaIssue::new(&path, "this question is required"));
                    }
                }
                Some(answer) => {
                    if answer.type_name() != field.kind.type_name() {
                        issues.push(SchemaIssue::new(
                            &path,
                            format!(
                                "expected a {} answer, got {}",
                                field.kind.type_name(),
                                answer.type_name()
                            ),
                        ));
                        continue;
                    }
                    if require_complete && required && answer.is_blank() {
                        issues.push(SchemaIssue::new(&path, "this question is required"));
                    }
                    check_value(&field.kind, answer, &path, &mut issues);
                }
            }
        }
    }

    // An answer for a field this version does not contain is a client bug, and
    // silently dropping it would lose data without telling anyone.
    for field_id in answers.keys() {
        if !known.contains(field_id.as_str()) {
            issues.push(SchemaIssue::new(
                format!("/{field_id}"),
                "no such question in this version of the form",
            ));
        }
    }

    issues
}

fn check_value(kind: &FieldKind, answer: &Answer, path: &str, out: &mut Vec<SchemaIssue>) {
    match (kind, answer) {
        (FieldKind::ShortText { max_length }, Answer::ShortText { value })
        | (FieldKind::LongText { max_length }, Answer::LongText { value }) => {
            if let Some(max) = max_length
                && value.chars().count() > *max as usize
            {
                out.push(SchemaIssue::new(
                    path,
                    format!("longer than {max} characters"),
                ));
            }
        }

        (FieldKind::Email {}, Answer::Email { value }) => {
            // Deliberately loose: the address was already proven by the invite
            // reaching them, and strict RFC validation rejects valid addresses.
            let v = value.trim();
            if !v.is_empty() && (!v.contains('@') || v.starts_with('@') || v.ends_with('@')) {
                out.push(SchemaIssue::new(path, "not a valid email address"));
            }
        }

        (FieldKind::Number { min, max, integer }, Answer::Number { value }) => {
            if *integer && value.fract() != 0.0 {
                out.push(SchemaIssue::new(path, "must be a whole number"));
            }
            if let Some(min) = min
                && value < min
            {
                out.push(SchemaIssue::new(path, format!("must be at least {min}")));
            }
            if let Some(max) = max
                && value > max
            {
                out.push(SchemaIssue::new(path, format!("must be at most {max}")));
            }
        }

        (FieldKind::Date { min, max }, Answer::Date { value }) => {
            if let Some(min) = min
                && value < min
            {
                out.push(SchemaIssue::new(path, format!("must be on or after {min}")));
            }
            if let Some(max) = max
                && value > max
            {
                out.push(SchemaIssue::new(
                    path,
                    format!("must be on or before {max}"),
                ));
            }
        }

        (FieldKind::SingleSelect { options }, Answer::SingleSelect { value }) => {
            if !value.is_empty() && !options.iter().any(|o| o.id == *value) {
                out.push(SchemaIssue::new(path, "not one of the offered options"));
            }
        }

        (
            FieldKind::MultiSelect {
                options,
                min_selected,
                max_selected,
            },
            Answer::MultiSelect { value },
        ) => {
            for chosen in value {
                if !options.iter().any(|o| o.id == *chosen) {
                    out.push(SchemaIssue::new(path, "not one of the offered options"));
                    break;
                }
            }
            let mut seen = std::collections::HashSet::new();
            if value.iter().any(|v| !seen.insert(v)) {
                out.push(SchemaIssue::new(path, "the same option was chosen twice"));
            }
            if let Some(min) = min_selected
                && !value.is_empty()
                && (value.len() as u32) < *min
            {
                out.push(SchemaIssue::new(path, format!("choose at least {min}")));
            }
            if let Some(max) = max_selected
                && (value.len() as u32) > *max
            {
                out.push(SchemaIssue::new(path, format!("choose at most {max}")));
            }
        }

        (FieldKind::File { max_files, .. }, Answer::File { value }) => {
            if value.len() as u32 > *max_files {
                out.push(SchemaIssue::new(path, format!("at most {max_files} files")));
            }
        }

        (FieldKind::Checkbox {}, Answer::Checkbox { .. }) => {}

        // Mismatched pairs are already reported by the caller.
        _ => {}
    }
}

/// One row destined for `submission_answers`. Multi-select and file answers
/// produce several, which is what makes their distribution query identical to a
/// single-select's.
#[derive(Debug, Clone)]
pub struct AnswerRow {
    pub field_id: String,
    pub field_type: &'static str,
    pub ordinal: i32,
    pub value_text: Option<String>,
    pub value_num: Option<f64>,
    pub value_bool: Option<bool>,
    pub value_date: Option<chrono::NaiveDate>,
    pub value_attachment_id: Option<Uuid>,
}

impl AnswerRow {
    fn new(field_id: &str, field_type: &'static str, ordinal: i32) -> Self {
        Self {
            field_id: field_id.to_string(),
            field_type,
            ordinal,
            value_text: None,
            value_num: None,
            value_bool: None,
            value_date: None,
            value_attachment_id: None,
        }
    }
}

/// Flattens answers into rows, in the document order of the given schema.
///
/// Blank answers produce no rows: a skipped optional question is an absence, so
/// "how many answered this" stays a plain `count(*)`.
///
/// A question logic hid produces no rows either — this is the only place the
/// stripping happens. The draft keeps the answer, so toggling a condition back
/// and forth never destroys what somebody typed, and re-serving the form
/// recomputes visibility from the same unreduced map rather than from a
/// progressively smaller one.
pub fn explode(schema: &FormSchema, answers: &AnswerMap, logic: &Evaluation) -> Vec<AnswerRow> {
    let mut rows = Vec::new();

    for section in &schema.sections {
        for field in &section.fields {
            let Some(answer) = answers.get(&field.id) else {
                continue;
            };
            if answer.is_blank() || logic.is_hidden(&field.id) {
                continue;
            }
            let ty = answer.type_name();

            match answer {
                Answer::ShortText { value }
                | Answer::LongText { value }
                | Answer::Email { value } => {
                    let mut row = AnswerRow::new(&field.id, ty, 0);
                    row.value_text = Some(value.clone());
                    rows.push(row);
                }
                Answer::SingleSelect { value } => {
                    let mut row = AnswerRow::new(&field.id, ty, 0);
                    row.value_text = Some(value.clone());
                    rows.push(row);
                }
                Answer::Number { value } => {
                    let mut row = AnswerRow::new(&field.id, ty, 0);
                    row.value_num = Some(*value);
                    rows.push(row);
                }
                Answer::Checkbox { value } => {
                    let mut row = AnswerRow::new(&field.id, ty, 0);
                    row.value_bool = Some(*value);
                    rows.push(row);
                }
                Answer::Date { value } => {
                    let mut row = AnswerRow::new(&field.id, ty, 0);
                    row.value_date = Some(*value);
                    rows.push(row);
                }
                Answer::MultiSelect { value } => {
                    for (i, option_id) in value.iter().enumerate() {
                        let mut row = AnswerRow::new(&field.id, ty, i as i32);
                        row.value_text = Some(option_id.clone());
                        rows.push(row);
                    }
                }
                Answer::File { value } => {
                    for (i, attachment_id) in value.iter().enumerate() {
                        let mut row = AnswerRow::new(&field.id, ty, i as i32);
                        row.value_attachment_id = Some(*attachment_id);
                        rows.push(row);
                    }
                }
            }
        }
    }

    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schema::{Choice, Field, Pagination, Section};

    fn opt(id: &str) -> Choice {
        Choice {
            id: id.into(),
            key: None,
            label: id.into(),
        }
    }

    fn schema(fields: Vec<Field>) -> FormSchema {
        FormSchema {
            schema_version: 1,
            pagination: Pagination::Single,
            rules: Vec::new(),
            sections: vec![Section {
                id: "sec_aaaaaaaa".into(),
                title: "S".into(),
                description: None,
                visible_if: None,
                continues_page: false,
                fields,
            }],
        }
    }

    fn field(id: &str, required: bool, kind: FieldKind) -> Field {
        Field {
            id: id.into(),
            key: None,
            label: "Q".into(),
            help: None,
            required,
            visible_if: None,
            required_if: None,
            kind,
        }
    }

    fn answers(pairs: Vec<(&str, Answer)>) -> AnswerMap {
        pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
    }

    fn messages(issues: &[SchemaIssue]) -> Vec<String> {
        issues.iter().map(|i| i.message.clone()).collect()
    }

    #[test]
    fn a_partial_draft_saves_but_does_not_submit() {
        let s = schema(vec![field(
            "fld_aaaaaaaa",
            true,
            FieldKind::ShortText { max_length: None },
        )]);
        let empty = answers(vec![]);

        assert!(
            validate(&s, &empty, false, &Evaluation::default()).is_empty(),
            "autosave must accept a blank draft"
        );
        assert!(
            messages(&validate(&s, &empty, true, &Evaluation::default()))
                .iter()
                .any(|m| m == "this question is required")
        );
    }

    #[test]
    fn whitespace_does_not_satisfy_a_required_field() {
        let s = schema(vec![field(
            "fld_aaaaaaaa",
            true,
            FieldKind::ShortText { max_length: None },
        )]);
        let a = answers(vec![(
            "fld_aaaaaaaa",
            Answer::ShortText {
                value: "   ".into(),
            },
        )]);
        assert!(
            messages(&validate(&s, &a, true, &Evaluation::default()))
                .iter()
                .any(|m| m == "this question is required")
        );
    }

    #[test]
    fn an_unchecked_checkbox_is_an_answer_not_a_blank() {
        let s = schema(vec![field("fld_aaaaaaaa", true, FieldKind::Checkbox {})]);
        let a = answers(vec![("fld_aaaaaaaa", Answer::Checkbox { value: false })]);
        assert!(validate(&s, &a, true, &Evaluation::default()).is_empty());
    }

    #[test]
    fn answer_type_must_match_the_field() {
        let s = schema(vec![field(
            "fld_aaaaaaaa",
            false,
            FieldKind::Number {
                min: None,
                max: None,
                integer: false,
            },
        )]);
        let a = answers(vec![(
            "fld_aaaaaaaa",
            Answer::ShortText { value: "12".into() },
        )]);
        assert!(
            messages(&validate(&s, &a, false, &Evaluation::default()))
                .iter()
                .any(|m| m.contains("expected a number answer"))
        );
    }

    #[test]
    fn an_option_outside_the_offered_set_is_rejected() {
        let s = schema(vec![field(
            "fld_aaaaaaaa",
            false,
            FieldKind::SingleSelect {
                options: vec![opt("opt_aaaaaaaa")],
            },
        )]);
        let a = answers(vec![(
            "fld_aaaaaaaa",
            Answer::SingleSelect {
                value: "opt_sneaky".into(),
            },
        )]);
        assert!(
            messages(&validate(&s, &a, false, &Evaluation::default()))
                .iter()
                .any(|m| m == "not one of the offered options")
        );
    }

    #[test]
    fn an_answer_for_an_unknown_field_is_reported_not_dropped() {
        let s = schema(vec![]);
        let a = answers(vec![("fld_ghostghost", Answer::Checkbox { value: true })]);
        assert!(
            messages(&validate(&s, &a, false, &Evaluation::default()))
                .iter()
                .any(|m| m.contains("no such question"))
        );
    }

    #[test]
    fn numeric_and_length_bounds_are_enforced() {
        let s = schema(vec![
            field(
                "fld_aaaaaaaa",
                false,
                FieldKind::Number {
                    min: Some(1.0),
                    max: Some(5.0),
                    integer: true,
                },
            ),
            field(
                "fld_bbbbbbbb",
                false,
                FieldKind::ShortText {
                    max_length: Some(3),
                },
            ),
        ]);
        let a = answers(vec![
            ("fld_aaaaaaaa", Answer::Number { value: 2.5 }),
            (
                "fld_bbbbbbbb",
                Answer::ShortText {
                    value: "toolong".into(),
                },
            ),
        ]);
        let m = messages(&validate(&s, &a, false, &Evaluation::default()));
        assert!(m.iter().any(|x| x == "must be a whole number"), "{m:?}");
        assert!(m.iter().any(|x| x.contains("longer than 3")), "{m:?}");
    }

    #[test]
    fn multi_select_writes_one_row_per_option_in_order() {
        let s = schema(vec![field(
            "fld_aaaaaaaa",
            false,
            FieldKind::MultiSelect {
                options: vec![opt("opt_aaaaaaaa"), opt("opt_bbbbbbbb")],
                min_selected: None,
                max_selected: None,
            },
        )]);
        let a = answers(vec![(
            "fld_aaaaaaaa",
            Answer::MultiSelect {
                value: vec!["opt_aaaaaaaa".into(), "opt_bbbbbbbb".into()],
            },
        )]);

        let rows = explode(&s, &a, &Evaluation::default());
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].ordinal, 0);
        assert_eq!(rows[1].ordinal, 1);
        // Option ids, never labels.
        assert_eq!(rows[0].value_text.as_deref(), Some("opt_aaaaaaaa"));
        assert_eq!(rows[1].value_text.as_deref(), Some("opt_bbbbbbbb"));
    }

    #[test]
    fn skipped_and_blank_answers_produce_no_rows() {
        let s = schema(vec![
            field(
                "fld_aaaaaaaa",
                false,
                FieldKind::ShortText { max_length: None },
            ),
            field(
                "fld_bbbbbbbb",
                false,
                FieldKind::ShortText { max_length: None },
            ),
            field("fld_cccccccc", false, FieldKind::Checkbox {}),
        ]);
        // First answered, second blank, third absent entirely.
        let a = answers(vec![
            (
                "fld_aaaaaaaa",
                Answer::ShortText {
                    value: "Ada".into(),
                },
            ),
            ("fld_bbbbbbbb", Answer::ShortText { value: "  ".into() }),
        ]);

        let rows = explode(&s, &a, &Evaluation::default());
        assert_eq!(rows.len(), 1, "only the answered question produces a row");
        assert_eq!(rows[0].field_id, "fld_aaaaaaaa");
    }

    #[test]
    fn exactly_one_value_column_is_set_per_row() {
        let s = schema(vec![
            field(
                "fld_aaaaaaaa",
                false,
                FieldKind::ShortText { max_length: None },
            ),
            field(
                "fld_bbbbbbbb",
                false,
                FieldKind::Number {
                    min: None,
                    max: None,
                    integer: false,
                },
            ),
            field("fld_cccccccc", false, FieldKind::Checkbox {}),
            field(
                "fld_dddddddd",
                false,
                FieldKind::Date {
                    min: None,
                    max: None,
                },
            ),
        ]);
        let a = answers(vec![
            ("fld_aaaaaaaa", Answer::ShortText { value: "x".into() }),
            ("fld_bbbbbbbb", Answer::Number { value: 1.0 }),
            ("fld_cccccccc", Answer::Checkbox { value: true }),
            (
                "fld_dddddddd",
                Answer::Date {
                    value: "2026-01-01".parse().unwrap(),
                },
            ),
        ]);

        // Mirrors the table's num_nonnulls(...) = 1 CHECK constraint.
        for row in explode(&s, &a, &Evaluation::default()) {
            let set = [
                row.value_text.is_some(),
                row.value_num.is_some(),
                row.value_bool.is_some(),
                row.value_date.is_some(),
                row.value_attachment_id.is_some(),
            ]
            .iter()
            .filter(|x| **x)
            .count();
            assert_eq!(set, 1, "field {} set {set} value columns", row.field_id);
        }
    }

    #[test]
    fn rows_come_back_in_document_order() {
        let s = schema(vec![
            field(
                "fld_aaaaaaaa",
                false,
                FieldKind::ShortText { max_length: None },
            ),
            field(
                "fld_bbbbbbbb",
                false,
                FieldKind::ShortText { max_length: None },
            ),
        ]);
        // Inserted in reverse; the map is keyed by id, so order must come from
        // the schema, not the answer map.
        let a = answers(vec![
            (
                "fld_bbbbbbbb",
                Answer::ShortText {
                    value: "second".into(),
                },
            ),
            (
                "fld_aaaaaaaa",
                Answer::ShortText {
                    value: "first".into(),
                },
            ),
        ]);
        let rows = explode(&s, &a, &Evaluation::default());
        assert_eq!(rows[0].field_id, "fld_aaaaaaaa");
        assert_eq!(rows[1].field_id, "fld_bbbbbbbb");
    }

    #[test]
    fn a_text_block_takes_no_answer() {
        let s = schema(vec![field(
            "fld_aaaaaaaa",
            false,
            FieldKind::TextBlock { body: "Read me".into() },
        )]);
        // Nothing to answer, so a finished form with nothing for it is fine...
        assert!(validate(&s, &AnswerMap::new(), true, &Evaluation::default()).is_empty());
        // ...and anything sent for it is a mismatch, not a value to store.
        let a = answers(vec![("fld_aaaaaaaa", Answer::ShortText { value: "x".into() })]);
        assert_eq!(validate(&s, &a, false, &Evaluation::default()).len(), 1);
    }
}
