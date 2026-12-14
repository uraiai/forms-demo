// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Turning stored answers back into something a form owner can read.
//!
//! Everything here is pure: the repository fetches rows, this decides what a
//! column is, rebuilds an [`Answer`] out of its exploded rows, and renders a
//! cell for CSV. Keeping it out of `repo` is what makes the version-merging
//! rules -- which are the fiddly part -- unit-testable without a database.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use uuid::Uuid;

use super::answer::{Answer, AnswerMap};
use super::schema::Choice;

/// One field as a single published version recorded it, straight out of
/// `form_version_fields`.
#[derive(Debug, Clone)]
pub struct VersionField {
    pub form_version_id: Uuid,
    pub version: i32,
    pub field_id: String,
    pub label: String,
    pub field_type: String,
    pub required: bool,
    pub section_position: i32,
    pub field_position: i32,
    /// Empty for everything but the select kinds.
    pub options: Vec<Choice>,
}

/// A column of the responses table: one question, reconciled across every
/// version of the form that contained it.
#[derive(Debug, Clone, Serialize)]
pub struct Column {
    pub field_id: String,
    /// The newest version's label. Renaming a question does not split its
    /// history, so the newest wording is the one to show.
    pub label: String,
    pub field_type: String,
    pub required: bool,
    /// Every option id ever offered for this field, labelled by the newest
    /// version that offered it. A respondent on an older version can then
    /// still have their answer resolved to a label rather than a raw id.
    pub options: Vec<Choice>,
    /// False for a question the newest version dropped. Its answers still
    /// exist, so the column stays -- at the end of the table, flagged.
    pub in_current_version: bool,
    /// The field's type or option set changed between versions, so aggregating
    /// it hides a shifted question. The view puts a notice on its chart.
    pub diverged: bool,
}

/// Merges the per-version rows into one column list.
///
/// Ordering is the newest version's document order, with questions only older
/// versions contained appended after it -- newest of those first, so a column
/// does not jump around as versions accumulate.
pub fn build_columns(fields: &[VersionField]) -> Vec<Column> {
    let Some(current) = fields.iter().map(|f| f.version).max() else {
        return Vec::new();
    };

    // Ascending, so a later version's label simply overwrites an earlier one.
    let mut ordered: Vec<&VersionField> = fields.iter().collect();
    ordered.sort_by_key(|f| f.version);

    let mut accs: BTreeMap<&str, Acc> = BTreeMap::new();
    for field in ordered {
        accs.entry(field.field_id.as_str())
            .or_insert_with(|| Acc::new(field))
            .observe(field);
    }

    let mut columns: Vec<(&Acc, Column)> = accs
        .values()
        .map(|acc| (acc, acc.column(current)))
        .collect();

    columns.sort_by(|(a, ca), (b, cb)| {
        // Current-version questions first, in document order. Retired ones
        // after, newest version first.
        cb.in_current_version
            .cmp(&ca.in_current_version)
            .then(b.newest.version.cmp(&a.newest.version))
            .then(a.newest.section_position.cmp(&b.newest.section_position))
            .then(a.newest.field_position.cmp(&b.newest.field_position))
            .then(a.newest.field_id.cmp(&b.newest.field_id))
    });

    columns.into_iter().map(|(_, c)| c).collect()
}

/// A field's rows across versions, folded down as they are seen.
struct Acc {
    newest: VersionField,
    /// Insertion-ordered so a select's options keep the order they were
    /// offered in; a `BTreeMap` would silently alphabetise them.
    options: Vec<Choice>,
    types: BTreeSet<String>,
    option_sets: BTreeSet<String>,
}

impl Acc {
    fn new(field: &VersionField) -> Self {
        Self {
            newest: field.clone(),
            options: Vec::new(),
            types: BTreeSet::new(),
            option_sets: BTreeSet::new(),
        }
    }

    fn observe(&mut self, field: &VersionField) {
        // Called in ascending version order, so the last write wins.
        self.newest = field.clone();
        self.types.insert(field.field_type.clone());

        let mut ids: Vec<&str> = field.options.iter().map(|o| o.id.as_str()).collect();
        ids.sort_unstable();
        self.option_sets.insert(ids.join(","));

        for option in &field.options {
            match self.options.iter_mut().find(|o| o.id == option.id) {
                Some(existing) => existing.label = option.label.clone(),
                None => self.options.push(option.clone()),
            }
        }
    }

    fn column(&self, current_version: i32) -> Column {
        Column {
            field_id: self.newest.field_id.clone(),
            label: self.newest.label.clone(),
            field_type: self.newest.field_type.clone(),
            required: self.newest.required,
            options: self.options.clone(),
            in_current_version: self.newest.version == current_version,
            // One type or one option set across every version is the quiet
            // case; anything else is a question that moved under its answers.
            diverged: self.types.len() > 1 || self.option_sets.len() > 1,
        }
    }
}

/// One row of `submission_answers`, before it is folded back into an [`Answer`].
#[derive(Debug, Clone)]
pub struct StoredAnswer {
    pub submission_id: Uuid,
    pub field_id: String,
    pub field_type: String,
    pub ordinal: i32,
    pub value_text: Option<String>,
    pub value_num: Option<f64>,
    pub value_bool: Option<bool>,
    pub value_date: Option<chrono::NaiveDate>,
    pub value_attachment_id: Option<Uuid>,
}

/// Rebuilds the answer map of one submission from its exploded rows.
///
/// Submitted answers are read from `submission_answers` rather than from the
/// draft jsonb even though both are written in the same transaction: the
/// explode is what analytics counts, so the single-submission view has to agree
/// with it exactly -- a blank answer produces no row, and must not reappear here
/// as an empty cell.
///
/// Rows for a field this function cannot make sense of are dropped rather than
/// guessed at; the CHECK constraint means that can only happen if the stored
/// type is not one we know.
pub fn rows_to_answers(rows: &[StoredAnswer]) -> AnswerMap {
    let mut by_field: BTreeMap<&str, Vec<&StoredAnswer>> = BTreeMap::new();
    for row in rows {
        by_field.entry(row.field_id.as_str()).or_default().push(row);
    }

    let mut answers = AnswerMap::new();
    for (field_id, mut group) in by_field {
        group.sort_by_key(|r| r.ordinal);
        let first = group[0];

        let answer = match first.field_type.as_str() {
            "short_text" => first
                .value_text
                .clone()
                .map(|v| Answer::ShortText { value: v }),
            "long_text" => first
                .value_text
                .clone()
                .map(|v| Answer::LongText { value: v }),
            "email" => first.value_text.clone().map(|v| Answer::Email { value: v }),
            "single_select" => first
                .value_text
                .clone()
                .map(|v| Answer::SingleSelect { value: v }),
            "number" => first.value_num.map(|value| Answer::Number { value }),
            "checkbox" => first.value_bool.map(|value| Answer::Checkbox { value }),
            "date" => first.value_date.map(|value| Answer::Date { value }),
            "multi_select" => Some(Answer::MultiSelect {
                value: group.iter().filter_map(|r| r.value_text.clone()).collect(),
            }),
            "file" => Some(Answer::File {
                value: group.iter().filter_map(|r| r.value_attachment_id).collect(),
            }),
            _ => None,
        };

        if let Some(answer) = answer {
            answers.insert(field_id.to_string(), answer);
        }
    }

    answers
}

/// Renders one answer as a single CSV cell.
///
/// Selects store option ids and files store attachment ids, so both need a
/// lookup: `options` is the merged option list from the column, `files` maps an
/// attachment id to its filename. An id with nothing to resolve it to -- an
/// option a version removed, a file since deleted -- falls back to the id,
/// which is still better than an empty cell.
pub fn render_cell(answer: &Answer, options: &[Choice], files: &BTreeMap<Uuid, String>) -> String {
    let label = |id: &str| {
        options
            .iter()
            .find(|o| o.id == id)
            .map(|o| o.label.clone())
            .unwrap_or_else(|| id.to_string())
    };

    match answer {
        Answer::ShortText { value } | Answer::LongText { value } | Answer::Email { value } => {
            value.clone()
        }
        Answer::Number { value } => value.to_string(),
        Answer::Date { value } => value.to_string(),
        Answer::Checkbox { value } => if *value { "yes" } else { "no" }.to_string(),
        Answer::SingleSelect { value } => label(value),
        Answer::MultiSelect { value } => value
            .iter()
            .map(|v| label(v))
            .collect::<Vec<_>>()
            .join("; "),
        Answer::File { value } => value
            .iter()
            .map(|id| files.get(id).cloned().unwrap_or_else(|| id.to_string()))
            .collect::<Vec<_>>()
            .join("; "),
    }
}

/// Quotes a CSV field. Excel-compatible: CRLF line endings are the caller's
/// job, doubled quotes are this one's.
pub fn csv_field(raw: &str) -> String {
    if raw.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", raw.replace('"', "\"\""))
    } else {
        raw.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choice(id: &str, label: &str) -> Choice {
        Choice {
            id: id.into(),
            key: None,
            label: label.into(),
        }
    }

    fn field(
        version: i32,
        field_id: &str,
        label: &str,
        ty: &str,
        options: Vec<Choice>,
    ) -> VersionField {
        VersionField {
            form_version_id: Uuid::nil(),
            version,
            field_id: field_id.into(),
            label: label.into(),
            field_type: ty.into(),
            required: false,
            section_position: 0,
            field_position: 0,
            options,
        }
    }

    #[test]
    fn a_renamed_question_stays_one_column_under_its_newest_label() {
        let columns = build_columns(&[
            field(1, "fld_a", "Naem", "short_text", vec![]),
            field(2, "fld_a", "Name", "short_text", vec![]),
        ]);

        assert_eq!(columns.len(), 1);
        assert_eq!(columns[0].label, "Name");
        assert!(!columns[0].diverged, "a typo fix is not a divergence");
    }

    #[test]
    fn a_renamed_option_keeps_its_id_and_takes_the_newest_label() {
        let columns = build_columns(&[
            field(
                1,
                "fld_a",
                "Size",
                "single_select",
                vec![choice("opt_m", "M")],
            ),
            field(
                2,
                "fld_a",
                "Size",
                "single_select",
                vec![choice("opt_m", "Medium")],
            ),
        ]);

        assert_eq!(columns[0].options, vec![choice("opt_m", "Medium")]);
        assert!(!columns[0].diverged);
    }

    #[test]
    fn options_a_later_version_dropped_are_still_resolvable() {
        let columns = build_columns(&[
            field(
                1,
                "fld_a",
                "Size",
                "single_select",
                vec![choice("opt_s", "S"), choice("opt_m", "M")],
            ),
            field(
                2,
                "fld_a",
                "Size",
                "single_select",
                vec![choice("opt_m", "M")],
            ),
        ]);

        // Answers against opt_s still exist, so its label has to survive.
        assert_eq!(
            columns[0].options,
            vec![choice("opt_s", "S"), choice("opt_m", "M")]
        );
        assert!(
            columns[0].diverged,
            "the option set changed between versions"
        );
    }

    #[test]
    fn a_changed_type_is_flagged_as_divergent() {
        let columns = build_columns(&[
            field(1, "fld_a", "How many", "short_text", vec![]),
            field(2, "fld_a", "How many", "number", vec![]),
        ]);

        assert!(columns[0].diverged);
        assert_eq!(columns[0].field_type, "number");
    }

    #[test]
    fn a_retired_question_sorts_after_the_current_ones() {
        let mut gone = field(1, "fld_gone", "Old", "short_text", vec![]);
        gone.field_position = 0;
        let mut kept = field(2, "fld_kept", "New", "short_text", vec![]);
        kept.field_position = 1;

        let columns = build_columns(&[gone, kept]);

        assert_eq!(columns[0].field_id, "fld_kept");
        assert!(columns[0].in_current_version);
        assert_eq!(columns[1].field_id, "fld_gone");
        assert!(!columns[1].in_current_version);
    }

    fn row(field_id: &str, ty: &str, ordinal: i32) -> StoredAnswer {
        StoredAnswer {
            submission_id: Uuid::nil(),
            field_id: field_id.into(),
            field_type: ty.into(),
            ordinal,
            value_text: None,
            value_num: None,
            value_bool: None,
            value_date: None,
            value_attachment_id: None,
        }
    }

    #[test]
    fn multi_select_rows_fold_back_in_ordinal_order() {
        let mut second = row("fld_a", "multi_select", 1);
        second.value_text = Some("opt_b".into());
        let mut first = row("fld_a", "multi_select", 0);
        first.value_text = Some("opt_a".into());

        // Deliberately out of order: ordinal is the authority, not row order.
        let answers = rows_to_answers(&[second, first]);

        match &answers["fld_a"] {
            Answer::MultiSelect { value } => assert_eq!(value, &["opt_a", "opt_b"]),
            other => panic!("expected a multi_select, got {other:?}"),
        }
    }

    #[test]
    fn each_scalar_type_folds_back_to_its_own_variant() {
        let mut num = row("fld_n", "number", 0);
        num.value_num = Some(12.0);
        let mut check = row("fld_c", "checkbox", 0);
        check.value_bool = Some(false);
        let mut date = row("fld_d", "date", 0);
        date.value_date = Some("2026-03-01".parse().unwrap());

        let answers = rows_to_answers(&[num, check, date]);

        assert!(matches!(answers["fld_n"], Answer::Number { value } if value == 12.0));
        assert!(matches!(
            answers["fld_c"],
            Answer::Checkbox { value: false }
        ));
        assert!(matches!(answers["fld_d"], Answer::Date { .. }));
    }

    #[test]
    fn a_select_cell_renders_its_label_and_an_unknown_id_renders_itself() {
        let options = vec![choice("opt_m", "Medium")];
        let no_files = BTreeMap::new();

        assert_eq!(
            render_cell(
                &Answer::SingleSelect {
                    value: "opt_m".into()
                },
                &options,
                &no_files
            ),
            "Medium"
        );
        assert_eq!(
            render_cell(
                &Answer::SingleSelect {
                    value: "opt_ghost".into()
                },
                &options,
                &no_files
            ),
            "opt_ghost"
        );
        assert_eq!(
            render_cell(
                &Answer::MultiSelect {
                    value: vec!["opt_m".into(), "opt_ghost".into()]
                },
                &options,
                &no_files
            ),
            "Medium; opt_ghost"
        );
    }

    #[test]
    fn a_file_cell_renders_filenames() {
        let kept = Uuid::from_u128(1);
        let gone = Uuid::from_u128(2);
        let files = BTreeMap::from([(kept, "CV.pdf".to_string())]);

        assert_eq!(
            render_cell(
                &Answer::File {
                    value: vec![kept, gone]
                },
                &[],
                &files
            ),
            format!("CV.pdf; {gone}")
        );
    }

    #[test]
    fn csv_quotes_only_what_needs_it() {
        assert_eq!(csv_field("plain"), "plain");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field("two\nlines"), "\"two\nlines\"");
    }
}
