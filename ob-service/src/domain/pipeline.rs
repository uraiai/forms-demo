// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! The rules a board runs on, with no database in sight.
//!
//! Everything here is pure: the repository fetches rows and writes them back,
//! and this decides what a lifecycle status is, what a template document means,
//! and where a dragged card's `position` lands. Keeping it out of `repo` is what
//! makes the fiddly parts -- the ordering arithmetic especially -- testable
//! without Postgres, the same split `responses` uses.

use serde::{Deserialize, Serialize};

/// Where a participant is in the response lifecycle, which is the part of a
/// board the service moves by itself.
///
/// Deliberately three states plus `Revoked`, not the four the analytics funnel
/// uses. `exchange` sets `invitations.opened_at` and
/// `submissions.first_opened_at` in one transaction, so "opened" and "started"
/// are the same instant and a column for each would always hold the same people.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LifecycleStatus {
    /// Invited, has not exchanged their token.
    Invited,
    /// Holds a session and a draft submission.
    InProgress,
    Submitted,
    /// The invitation was withdrawn. Unmapped by default, so these cards leave
    /// the board rather than inflating a column -- which also keeps the board
    /// agreeing with the analytics funnel, where every stage repeats the
    /// revoked filter.
    Revoked,
}

impl LifecycleStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Invited => "invited",
            Self::InProgress => "in_progress",
            Self::Submitted => "submitted",
            Self::Revoked => "revoked",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "invited" => Some(Self::Invited),
            "in_progress" => Some(Self::InProgress),
            "submitted" => Some(Self::Submitted),
            "revoked" => Some(Self::Revoked),
            _ => None,
        }
    }

    pub const ALL: [Self; 4] = [
        Self::Invited,
        Self::InProgress,
        Self::Submitted,
        Self::Revoked,
    ];
}

/// How urgent a card is. Display and filtering only -- manual position is the
/// sort order, so this never competes with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    None,
    Low,
    Medium,
    High,
    Urgent,
}

impl Priority {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Urgent => "urgent",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "none" => Some(Self::None),
            "low" => Some(Self::Low),
            "medium" => Some(Self::Medium),
            "high" => Some(Self::High),
            "urgent" => Some(Self::Urgent),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/// A reusable lane structure, as stored in `project_templates.definition`.
///
/// Read whole and copied into real rows on adopt. Nothing ever queries into it,
/// which is why it is a document rather than a table.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateDefinition {
    #[serde(default = "one")]
    pub template_version: u32,
    pub stages: Vec<TemplateStage>,
    #[serde(default)]
    pub labels: Vec<TemplateLabel>,
}

fn one() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateStage {
    /// Stable handle within the document. Not carried onto the stage row -- a
    /// project's stages are its own once adopted.
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub kind: StageKind,
    /// The lifecycle statuses this column absorbs. Two stages must not claim
    /// the same one; listing several on one stage is how they are combined.
    #[serde(default)]
    pub statuses: Vec<LifecycleStatus>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StageKind {
    System,
    Manual,
}

impl StageKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateLabel {
    pub name: String,
    pub color: String,
}

/// Palette tokens rather than hex, so the UI can theme a label in light and
/// dark. Mirrors the CHECK on `project_labels.color`.
pub const LABEL_COLORS: [&str; 10] = [
    "gray", "red", "orange", "amber", "green", "teal", "blue", "indigo", "purple", "pink",
];

pub fn is_label_color(raw: &str) -> bool {
    LABEL_COLORS.contains(&raw)
}

/// Rejects a template document that could not be adopted into valid rows.
///
/// Checked before a copy rather than relying on the database, because a partial
/// adopt would leave a half-built board: the status mapping is a separate table
/// from the stages, so the unique violation would land after the stages were
/// already written.
pub fn validate_template(def: &TemplateDefinition) -> Result<(), String> {
    if def.stages.is_empty() {
        return Err("a template needs at least one stage".into());
    }

    let mut seen_keys: Vec<&str> = Vec::new();
    let mut claimed: Vec<LifecycleStatus> = Vec::new();

    for stage in &def.stages {
        if stage.name.trim().is_empty() {
            return Err("a stage needs a name".into());
        }
        if seen_keys.contains(&stage.key.as_str()) {
            return Err(format!("duplicate stage key `{}`", stage.key));
        }
        seen_keys.push(&stage.key);

        if stage.kind == StageKind::Manual && !stage.statuses.is_empty() {
            return Err(format!(
                "stage `{}` is manual but claims lifecycle statuses",
                stage.key
            ));
        }
        if stage.kind == StageKind::System && stage.statuses.is_empty() {
            return Err(format!(
                "stage `{}` is a system stage but claims no statuses",
                stage.key
            ));
        }

        for status in &stage.statuses {
            if claimed.contains(status) {
                return Err(format!(
                    "status `{}` is claimed by more than one stage",
                    status.as_str()
                ));
            }
            claimed.push(*status);
        }
    }

    for label in &def.labels {
        if !is_label_color(&label.color) {
            return Err(format!("`{}` is not a label colour", label.color));
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Card ordering
// ---------------------------------------------------------------------------

/// Gap left between consecutive cards, so a drop between two of them is a
/// midpoint rather than a rewrite of the column.
///
/// 65536 buys 16 halvings before two neighbours are adjacent, at no cost in an
/// `int4`. That matters because the system columns are unbounded -- a whole
/// cohort lands in "Invited" at once -- and that is also the most-dragged
/// column, so the renumber path has to be genuinely rare.
pub const POSITION_STRIDE: i32 = 65_536;

/// Where a card dropped between `before` and `after` should sit.
///
/// `before` is the card above the drop and `after` the one below; `None` on
/// either side means the end of the column. `Err(Renumber)` means the gap has
/// collapsed and the caller must rewrite the column's positions before
/// retrying -- callers must not invent a value, or two cards silently tie.
pub fn position_between(before: Option<i32>, after: Option<i32>) -> Result<i32, Renumber> {
    match (before, after) {
        (None, None) => Ok(0),
        // Dropped at the top: one stride above the current first card.
        (None, Some(after)) => after.checked_sub(POSITION_STRIDE).ok_or(Renumber),
        // Dropped at the bottom: one stride below the current last card.
        (Some(before), None) => before.checked_add(POSITION_STRIDE).ok_or(Renumber),
        (Some(before), Some(after)) => {
            // Widened first: two positions at opposite ends of the range make
            // both `after - before` and `before + after` overflow an i32, and a
            // renumber leaves exactly that spread. The result always lies
            // strictly between the two, so narrowing it back is safe.
            let span = i64::from(after) - i64::from(before);
            if span < 2 {
                return Err(Renumber);
            }
            Ok((i64::from(before) + span / 2) as i32)
        }
    }
}

/// The column has no room left between two cards and must be renumbered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Renumber;

#[cfg(test)]
mod tests {
    use super::*;

    fn stage(key: &str, kind: StageKind, statuses: &[LifecycleStatus]) -> TemplateStage {
        TemplateStage {
            key: key.into(),
            name: key.into(),
            description: None,
            kind,
            statuses: statuses.to_vec(),
        }
    }

    fn template(stages: Vec<TemplateStage>) -> TemplateDefinition {
        TemplateDefinition {
            template_version: 1,
            stages,
            labels: vec![],
        }
    }

    /// The palette is a closed set in three places -- this constant, the CHECK
    /// on `project_labels.color`, and the Tailwind class map the frontend
    /// spells out -- so an unknown token has to be refused here rather than
    /// reaching a database that would refuse it less legibly.
    #[test]
    fn only_palette_tokens_are_label_colours() {
        for color in LABEL_COLORS {
            assert!(is_label_color(color), "{color} is in the palette");
        }
        assert!(!is_label_color("puce"));
        assert!(!is_label_color("#ff0000"));
        assert!(!is_label_color("Red"), "the check is case-sensitive");
        assert!(!is_label_color(""));
    }

    #[test]
    fn a_status_may_be_claimed_by_only_one_stage() {
        let def = template(vec![
            stage("a", StageKind::System, &[LifecycleStatus::Invited]),
            stage("b", StageKind::System, &[LifecycleStatus::Invited]),
        ]);

        let err = validate_template(&def).unwrap_err();
        assert!(
            err.contains("invited"),
            "the message should name the status"
        );
    }

    #[test]
    fn one_stage_may_combine_several_statuses() {
        let def = template(vec![
            stage(
                "waiting",
                StageKind::System,
                &[LifecycleStatus::Invited, LifecycleStatus::InProgress],
            ),
            stage("done", StageKind::Manual, &[]),
        ]);

        assert!(validate_template(&def).is_ok());
    }

    #[test]
    fn a_status_claimed_by_no_stage_is_allowed_because_that_is_how_hiding_works() {
        let def = template(vec![
            stage("in", StageKind::System, &[LifecycleStatus::Submitted]),
            stage("done", StageKind::Manual, &[]),
        ]);

        assert!(
            validate_template(&def).is_ok(),
            "invited and in_progress being unmapped is a configuration, not an error"
        );
    }

    #[test]
    fn a_manual_stage_may_not_claim_a_status() {
        let def = template(vec![stage(
            "screening",
            StageKind::Manual,
            &[LifecycleStatus::Submitted],
        )]);

        assert!(validate_template(&def).is_err());
    }

    #[test]
    fn a_system_stage_with_no_statuses_is_a_manual_stage_mislabelled() {
        let def = template(vec![stage("nothing", StageKind::System, &[])]);

        assert!(validate_template(&def).is_err());
    }

    #[test]
    fn a_drop_between_two_cards_lands_halfway() {
        assert_eq!(position_between(Some(0), Some(65_536)), Ok(32_768));
    }

    #[test]
    fn a_drop_at_either_end_steps_one_stride_out() {
        assert_eq!(position_between(Some(100), None), Ok(100 + POSITION_STRIDE));
        assert_eq!(position_between(None, Some(100)), Ok(100 - POSITION_STRIDE));
        assert_eq!(position_between(None, None), Ok(0));
    }

    #[test]
    fn adjacent_neighbours_ask_for_a_renumber_rather_than_inventing_a_tie() {
        assert_eq!(position_between(Some(5), Some(6)), Err(Renumber));
        assert_eq!(position_between(Some(5), Some(5)), Err(Renumber));
    }

    #[test]
    fn a_midpoint_of_two_extreme_positions_does_not_overflow() {
        let mid = position_between(Some(i32::MIN + 1), Some(i32::MAX - 1)).unwrap();
        assert!(mid > i32::MIN && mid < i32::MAX);
    }

    #[test]
    fn stepping_past_the_end_of_the_range_asks_for_a_renumber() {
        assert_eq!(position_between(Some(i32::MAX - 1), None), Err(Renumber));
        assert_eq!(position_between(None, Some(i32::MIN + 1)), Err(Renumber));
    }

    #[test]
    fn a_respaced_column_has_room_to_drop_between_neighbours_again() {
        // What the renumber statement leaves behind: a full stride apart.
        let (first, second) = (0, POSITION_STRIDE);
        assert_eq!(position_between(Some(first), Some(second)), Ok(32_768));
    }

    #[test]
    fn every_lifecycle_status_round_trips_through_its_stored_string() {
        for status in LifecycleStatus::ALL {
            assert_eq!(LifecycleStatus::parse(status.as_str()), Some(status));
        }
    }
}
