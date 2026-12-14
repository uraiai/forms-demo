// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Moving an unfinished draft onto a newer published version.
//!
//! A submission pins the version it was served and keeps validating against it,
//! so a form cannot change under somebody halfway through answering it. That
//! invariant is right for the person mid-form and wrong for the far commoner
//! case: an author fixes a label, adds a condition, turns the form into pages,
//! publishes -- and everyone already invited goes on filling in last week's
//! form, with no way for anybody to notice.
//!
//! So a draft rolls forward when it costs the participant nothing. "Nothing" is
//! not a judgement call: every answer they have already given must still mean
//! exactly what it meant, which is what [`carries`] decides.

use std::collections::HashMap;

use super::answer::{Answer, AnswerMap};
use super::schema::{Field, FormSchema};

/// Why a draft has to stay where it is.
#[derive(Debug, PartialEq, Eq)]
pub struct Blocked {
    pub field_id: String,
    pub reason: Reason,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Reason {
    /// The new version has no such question.
    Removed,
    /// It has one, but it now takes a different kind of answer.
    Retyped,
    /// A choice they picked is no longer offered.
    OptionRemoved,
}

impl Reason {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Removed => "the question was removed",
            Self::Retyped => "the question changed type",
            Self::OptionRemoved => "an option they chose was removed",
        }
    }
}

/// Whether every answer already given survives a move to `next` untouched.
///
/// Deliberately answers only about what was *answered*. A question the new
/// version adds, makes required, hides, renames or reorders changes nothing
/// about work already done -- that is the whole point of rolling forward, and
/// treating any difference as a blocker would mean no draft ever moved.
///
/// A blank answer is not an answer. Clearing a text box leaves the key behind
/// until the next save, and that residue must not pin somebody to an old
/// version.
pub fn carries(next: &FormSchema, answers: &AnswerMap) -> Result<(), Blocked> {
    let fields: HashMap<&str, &Field> = next
        .sections
        .iter()
        .flat_map(|section| &section.fields)
        .map(|field| (field.id.as_str(), field))
        .collect();

    for (field_id, answer) in answers {
        if answer.is_blank() {
            continue;
        }

        let blocked = |reason| {
            Err(Blocked {
                field_id: field_id.clone(),
                reason,
            })
        };

        let Some(field) = fields.get(field_id.as_str()) else {
            return blocked(Reason::Removed);
        };
        if answer.type_name() != field.kind.type_name() {
            return blocked(Reason::Retyped);
        }

        // Selects store an option id, so an option that has gone takes the
        // answer's meaning with it -- the participant would be left holding a
        // choice the form can no longer show or validate.
        let chosen: &[String] = match answer {
            Answer::SingleSelect { value } => std::slice::from_ref(value),
            Answer::MultiSelect { value } => value,
            _ => &[],
        };
        if let Some(options) = field.kind.options() {
            for id in chosen {
                if !options.iter().any(|choice| &choice.id == id) {
                    return blocked(Reason::OptionRemoved);
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schema::{Choice, FieldKind, Pagination, Section};

    fn field(id: &str, kind: FieldKind) -> Field {
        Field {
            id: id.into(),
            key: None,
            label: id.into(),
            help: None,
            required: false,
            visible_if: None,
            required_if: None,
            kind,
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

    fn answers(pairs: Vec<(&str, Answer)>) -> AnswerMap {
        pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
    }

    fn choice(id: &str) -> Choice {
        Choice {
            id: id.into(),
            key: None,
            label: id.into(),
        }
    }

    #[test]
    fn a_draft_whose_questions_all_survive_moves() {
        let next = schema(vec![
            field("fld_aaaaaaaa", FieldKind::Email {}),
            // Added, required, and gated: none of it touches work already done.
            field("fld_cccccccc", FieldKind::Email {}),
        ]);
        let given = answers(vec![(
            "fld_aaaaaaaa",
            Answer::Email {
                value: "a@example.com".into(),
            },
        )]);

        assert_eq!(carries(&next, &given), Ok(()));
    }

    #[test]
    fn an_answer_to_a_removed_question_pins_the_draft() {
        let next = schema(vec![field("fld_aaaaaaaa", FieldKind::Email {})]);
        let given = answers(vec![(
            "fld_bbbbbbbb",
            Answer::ShortText {
                value: "kept".into(),
            },
        )]);

        assert_eq!(
            carries(&next, &given),
            Err(Blocked {
                field_id: "fld_bbbbbbbb".into(),
                reason: Reason::Removed
            })
        );
    }

    #[test]
    fn a_question_that_changed_type_pins_the_draft() {
        let next = schema(vec![field(
            "fld_aaaaaaaa",
            FieldKind::Number {
                min: None,
                max: None,
                integer: false,
            },
        )]);
        let given = answers(vec![(
            "fld_aaaaaaaa",
            Answer::ShortText {
                value: "forty".into(),
            },
        )]);

        assert_eq!(
            carries(&next, &given),
            Err(Blocked {
                field_id: "fld_aaaaaaaa".into(),
                reason: Reason::Retyped
            })
        );
    }

    #[test]
    fn losing_the_option_they_picked_pins_the_draft() {
        let next = schema(vec![field(
            "fld_aaaaaaaa",
            FieldKind::SingleSelect {
                options: vec![choice("opt_aaaaaaaa")],
            },
        )]);
        let given = answers(vec![(
            "fld_aaaaaaaa",
            Answer::SingleSelect {
                value: "opt_bbbbbbbb".into(),
            },
        )]);

        assert_eq!(
            carries(&next, &given),
            Err(Blocked {
                field_id: "fld_aaaaaaaa".into(),
                reason: Reason::OptionRemoved
            })
        );
    }

    #[test]
    fn renaming_an_option_keeps_the_draft_moving() {
        // Ids are identity; the label is not. This is the same rule the
        // responses table reconciles by.
        let mut renamed = choice("opt_aaaaaaaa");
        renamed.label = "Yes, definitely".into();
        let next = schema(vec![field(
            "fld_aaaaaaaa",
            FieldKind::SingleSelect {
                options: vec![renamed],
            },
        )]);
        let given = answers(vec![(
            "fld_aaaaaaaa",
            Answer::SingleSelect {
                value: "opt_aaaaaaaa".into(),
            },
        )]);

        assert_eq!(carries(&next, &given), Ok(()));
    }

    #[test]
    fn a_blank_answer_to_a_removed_question_does_not_pin_anything() {
        let next = schema(vec![field("fld_aaaaaaaa", FieldKind::Email {})]);
        let given = answers(vec![
            ("fld_bbbbbbbb", Answer::ShortText { value: "  ".into() }),
            ("fld_cccccccc", Answer::MultiSelect { value: Vec::new() }),
        ]);

        assert_eq!(carries(&next, &given), Ok(()));
    }

    #[test]
    fn an_untouched_draft_always_moves() {
        assert_eq!(carries(&schema(Vec::new()), &answers(Vec::new())), Ok(()));
    }
}
