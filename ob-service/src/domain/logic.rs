// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Conditional logic: which questions a given participant is actually asked.
//!
//! Pure and database-free, like `responses`. The repository loads a pinned
//! version and an answer map, this decides what is visible, what is required
//! and which rules failed, and the handlers act on the result. Keeping it out
//! of `repo` is what makes the fiddly parts — error polarity, key resolution,
//! the numeric bridge — testable without Postgres.
//!
//! ## Evaluated on the server, and only on the server
//!
//! `cellang` compiles to WASM and evaluating in the browser was the original
//! plan, but it derives `PartialEq` on `Value`, so `Int(50) != Double(50.0)`.
//! JavaScript has one number type and sends any safe integer as an `i64`, while
//! `Answer::Number { value: f64 }` arrives as a double — so `answers.n == 50`
//! is **true in a browser and false here**. The browser would show a question,
//! the participant would answer it, and this module would strip that answer as
//! hidden, with no error anywhere. `>` and `<` compare across the two, so a
//! test form built with `>` would pass.
//!
//! One evaluator means one deserializer and that whole class is impossible.
//! Anyone adding a browser evaluator must share *this Rust code* compiled to
//! wasm — never hand a JS object to cellang's own wasm entrypoint.
//!
//! ## Hiding does not cascade
//!
//! A hidden field's answer stays visible to every other expression. That makes
//! visibility a pure function of the whole answer map, so order does not
//! matter, forward references are correct by construction, and one pass is
//! enough. Cascade has no least fixed point — removing a key can make
//! `!has(x)` true and *show* a field — so the answer would depend on how many
//! passes you ran, and a participant could reload into a different form than
//! the one they saved.

use std::collections::{BTreeMap, BTreeSet};

use cellang::parser::{Expr, eval_ast, lower_source};
use cellang::{Key, Map, Runtime, Value};
use chrono::{DateTime, Utc};

use super::answer::{Answer, AnswerMap};
use super::schema::{Field, FieldKind, FormSchema};
use super::validate::SchemaIssue;

/// Everything an expression can see besides the answers.
pub struct Meta<'a> {
    pub now: DateTime<Utc>,
    pub email: &'a str,
    pub opens_at: Option<DateTime<Utc>>,
    pub closes_at: Option<DateTime<Utc>>,
}

/// What the logic decided for one participant, at one moment.
#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct Evaluation {
    /// Field ids the participant is not being asked. `required` does not apply
    /// to these, and their answers never reach `submission_answers`.
    pub hidden: BTreeSet<String>,
    /// Section ids the participant is not being shown.
    ///
    /// Redundant with `hidden` for a section that has questions -- every one of
    /// them is hidden too -- but not for one that has none. A title-and-
    /// description section is exactly what an author puts on a page of its own,
    /// and a client deriving "hidden" from "all its fields are hidden" would
    /// show that page to somebody the condition excludes.
    pub hidden_sections: BTreeSet<String>,
    /// Field ids a `required_if` has made mandatory. Visible fields only.
    pub required: BTreeSet<String>,
    /// Failed cross-field rules, addressed the same way answer issues are.
    pub issues: Vec<SchemaIssue>,
}

impl Evaluation {
    pub fn is_hidden(&self, field_id: &str) -> bool {
        self.hidden.contains(field_id)
    }
}

/// True when a form has no logic at all, which is the common case and lets
/// every caller skip the work entirely.
pub fn is_trivial(schema: &FormSchema) -> bool {
    schema.rules.is_empty()
        && schema.sections.iter().all(|s| {
            s.visible_if.is_none()
                && s.fields
                    .iter()
                    .all(|f| f.visible_if.is_none() && f.required_if.is_none())
        })
}

/// The single pass.
///
/// Sections first, because a hidden section hides its fields whatever their own
/// `visible_if` says. A rule whose target field is hidden is skipped: an issue
/// must only ever name a question the participant can actually see, or the
/// whole form.
pub fn evaluate(schema: &FormSchema, answers: &AnswerMap, meta: &Meta<'_>) -> Evaluation {
    let mut out = Evaluation::default();
    if is_trivial(schema) {
        return out;
    }

    let runtime = build_runtime(schema, answers, meta);

    for section in &schema.sections {
        // An error here hides the section: the overwhelming majority of runtime
        // errors are "the controlling answer is not there yet".
        let shown = eval_bool(&runtime, section.visible_if.as_deref(), false);
        if !shown {
            out.hidden_sections.insert(section.id.clone());
        }

        for field in &section.fields {
            let visible = shown && eval_bool(&runtime, field.visible_if.as_deref(), false);
            if !visible {
                out.hidden.insert(field.id.clone());
                continue;
            }
            // Only consulted for a visible field, and only when there is one:
            // *absent* means "adds nothing", where for `visible_if` absent
            // means "always shown". An error means "not required" -- a form you
            // cannot submit because of an expression you cannot see is a dead
            // end, and under-enforcing is recoverable by the team while
            // over-enforcing is not.
            if let Some(expr) = field.required_if.as_deref()
                && eval_bool(&runtime, Some(expr), false)
            {
                out.required.insert(field.id.clone());
            }
        }
    }

    for rule in &schema.rules {
        if rule
            .field
            .as_deref()
            .is_some_and(|f| out.hidden.contains(f))
        {
            continue;
        }
        // An erroring rule passes. It would otherwise fire at a moment the
        // author never intended — "end date must be after start date", shown
        // before either date exists — and on submit it would 422 forever.
        if !eval_bool(&runtime, Some(&rule.expression), true) {
            out.issues.push(SchemaIssue::new(
                rule.field
                    .as_deref()
                    .map_or_else(|| "/".to_string(), |f| format!("/{f}")),
                rule.message.clone(),
            ));
        }
    }

    out
}

/// `None` means "no expression", which is always the permissive answer.
/// `on_error` is the per-site polarity described on [`evaluate`].
fn eval_bool(runtime: &Runtime, expr: Option<&str>, on_error: bool) -> bool {
    let Some(source) = expr else { return true };

    match lower_source(source)
        .map_err(|e| e.to_string())
        .and_then(|ast| eval_ast(runtime, &ast).map_err(|e| e.to_string()))
    {
        Ok(Value::Bool(b)) => b,
        Ok(other) => {
            // Publish rejects a non-boolean expression, so reaching here means
            // a document written before that check, or by hand.
            tracing::warn!(expression = source, ?other, "expression is not a boolean");
            on_error
        }
        Err(error) => {
            tracing::warn!(expression = source, %error, "expression failed");
            on_error
        }
    }
}

// ---------------------------------------------------------------------------
// The context
// ---------------------------------------------------------------------------

fn build_runtime(schema: &FormSchema, answers: &AnswerMap, meta: &Meta<'_>) -> Runtime {
    let mut builder = Runtime::builder();
    builder
        .set_variable("answers", answer_map(schema, answers))
        .ok();
    builder.set_variable("now", timestamp(meta.now)).ok();
    builder.set_variable("participant", participant(meta)).ok();
    builder.set_variable("form", form(meta)).ok();
    builder.build()
}

/// Answers keyed by key-or-id.
///
/// An unanswered or blank question has **no key**, so `has(answers.x)` means
/// exactly "did they answer this". Filling absent keys with null would make
/// `has()` a tautology, which is a worse bug than the one it fixes.
fn answer_map(schema: &FormSchema, answers: &AnswerMap) -> Map {
    let mut map: BTreeMap<Key, Value> = BTreeMap::new();

    for field in fields(schema) {
        let Some(answer) = answers.get(&field.id) else {
            continue;
        };
        if answer.is_blank() {
            continue;
        }
        map.insert(name_of(field).to_string().into(), value_of(field, answer));
    }

    map.into()
}

/// A field's expression name: its key if the author gave it one, else its id.
/// Both are valid CEL identifiers, which is why bare ids work at all.
pub fn name_of(field: &Field) -> &str {
    field.key.as_deref().unwrap_or(&field.id)
}

/// An option's expression value: its key if it has one, else its id. Stored
/// answers always hold the id; this is the alias the author writes against.
fn option_name(field: &Field, option_id: &str) -> String {
    field
        .kind
        .options()
        .and_then(|options| options.iter().find(|o| o.id == option_id))
        .and_then(|o| o.key.clone())
        .unwrap_or_else(|| option_id.to_string())
}

fn value_of(field: &Field, answer: &Answer) -> Value {
    match answer {
        Answer::ShortText { value } | Answer::LongText { value } | Answer::Email { value } => {
            Value::String(value.clone())
        }
        // Int for a whole-number question, Double otherwise. cellang derives
        // equality, so `Int(50) != Double(50.0)` -- an author writing `== 50`
        // against an integer field must get the Int arm or the condition is
        // silently never true. `>` and `<` work across both either way.
        Answer::Number { value } => match field.kind {
            FieldKind::Number { integer: true, .. } => Value::Int(*value as i64),
            _ => Value::Double(*value),
        },
        Answer::Date { value } => value
            .and_hms_opt(0, 0, 0)
            .map(|dt| timestamp(DateTime::from_naive_utc_and_offset(dt, Utc)))
            .unwrap_or(Value::Null),
        Answer::Checkbox { value } => Value::Bool(*value),
        Answer::SingleSelect { value } => Value::String(option_name(field, value)),
        Answer::MultiSelect { value } => Value::List(
            value
                .iter()
                .map(|id| Value::String(option_name(field, id)))
                .collect::<Vec<_>>()
                .into(),
        ),
        Answer::File { value } => Value::List(
            value
                .iter()
                .map(|id| Value::String(id.to_string()))
                .collect::<Vec<_>>()
                .into(),
        ),
    }
}

fn participant(meta: &Meta<'_>) -> Map {
    let mut map: BTreeMap<Key, Value> = BTreeMap::new();
    map.insert(
        "email".to_string().into(),
        Value::String(meta.email.to_string()),
    );
    map.into()
}

fn form(meta: &Meta<'_>) -> Map {
    let mut map: BTreeMap<Key, Value> = BTreeMap::new();
    if let Some(at) = meta.opens_at {
        map.insert("opens_at".to_string().into(), timestamp(at));
    }
    if let Some(at) = meta.closes_at {
        map.insert("closes_at".to_string().into(), timestamp(at));
    }
    map.into()
}

/// chrono to `time`, which is what cellang's `Timestamp` speaks.
fn timestamp(at: DateTime<Utc>) -> Value {
    time::OffsetDateTime::from_unix_timestamp(at.timestamp())
        .map(Value::Timestamp)
        .unwrap_or(Value::Null)
}

// ---------------------------------------------------------------------------
// Static analysis, for publish-time checks and the client's debounce
// ---------------------------------------------------------------------------

/// Why an expression cannot be published.
#[derive(Debug, PartialEq, Eq)]
pub enum ExprProblem {
    /// Did not parse.
    Malformed(String),
    /// Names something that is not a question in this version.
    UnknownReference(String),
    /// Parses, but could never be used as a condition.
    NotBoolean,
}

/// Every `answers.<name>` an expression reads.
///
/// Drives two things: publish rejects a name that resolves to nothing, and the
/// participant page flushes its autosave immediately when an answer something
/// depends on changes, rather than waiting out the debounce.
pub fn references(source: &str) -> Result<BTreeSet<String>, ExprProblem> {
    let ast = lower_source(source).map_err(|e| ExprProblem::Malformed(e.to_string()))?;
    let mut found = BTreeSet::new();
    walk(&ast, &mut found);
    Ok(found)
}

fn walk(expr: &Expr, out: &mut BTreeSet<String>) {
    match expr {
        Expr::Field { target, field } => {
            if matches!(&**target, Expr::Atom(cellang::parser::Atom::Ident(n)) if n == "answers") {
                out.insert(field.clone());
            }
            walk(target, out);
        }
        Expr::Unary { expr, .. } | Expr::Group(expr) | Expr::Dyn(expr) => walk(expr, out),
        Expr::Binary { lhs, rhs, .. } => {
            walk(lhs, out);
            walk(rhs, out);
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            walk(cond, out);
            walk(then_expr, out);
            walk(else_expr, out);
        }
        Expr::Call { func, args, .. } => {
            walk(func, out);
            args.iter().for_each(|a| walk(a, out));
        }
        Expr::Index { target, index } => {
            walk(target, out);
            walk(index, out);
        }
        Expr::List(items) => items.iter().for_each(|e| walk(e, out)),
        Expr::Map(pairs) => pairs.iter().for_each(|(k, v)| {
            walk(k, out);
            walk(v, out);
        }),
        Expr::Atom(_) => {}
    }
}

/// A string literal compared against a select's answer, e.g. the `"yes"` in
/// `answers.role == "yes"`. Publish checks each one names a real option, which
/// is what catches a typo that would otherwise make a condition silently never
/// fire — the commonest support ticket for conditional forms.
pub fn select_literals(source: &str) -> Vec<(String, String)> {
    let Ok(ast) = lower_source(source) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    collect_literals(&ast, &mut out);
    out
}

fn collect_literals(expr: &Expr, out: &mut Vec<(String, String)>) {
    use cellang::parser::{Atom, BinaryOp};

    if let Expr::Binary {
        op: BinaryOp::Eq | BinaryOp::Ne,
        lhs,
        rhs,
    } = expr
    {
        // Either order: `answers.x == "y"` and `"y" == answers.x`.
        for (a, b) in [(lhs, rhs), (rhs, lhs)] {
            if let (Expr::Field { target, field }, Expr::Atom(Atom::String(lit))) = (&**a, &**b)
                && matches!(&**target, Expr::Atom(Atom::Ident(n)) if n == "answers")
            {
                out.push((field.clone(), lit.clone()));
            }
        }
    }

    match expr {
        Expr::Unary { expr, .. } | Expr::Group(expr) | Expr::Dyn(expr) => {
            collect_literals(expr, out)
        }
        Expr::Binary { lhs, rhs, .. } => {
            collect_literals(lhs, out);
            collect_literals(rhs, out);
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            collect_literals(cond, out);
            collect_literals(then_expr, out);
            collect_literals(else_expr, out);
        }
        Expr::Call { args, .. } => args.iter().for_each(|a| collect_literals(a, out)),
        Expr::List(items) => items.iter().for_each(|e| collect_literals(e, out)),
        _ => {}
    }
}

/// Every name a select option may be written as, for the check above.
pub fn option_names(field: &Field) -> BTreeSet<String> {
    field
        .kind
        .options()
        .map(|options| {
            options
                .iter()
                .flat_map(|o| [o.id.clone()].into_iter().chain(o.key.clone()))
                .collect()
        })
        .unwrap_or_default()
}

/// Checks one expression against the names a version actually defines, and
/// against a form where every question has been answered.
///
/// The second half is a probe rather than a type check: cellang infers `Bool`
/// for any equality, so `answers.trl + 1` type-checks and then silently reads
/// as "hidden" for every participant. Evaluating it once against a fully
/// answered form is what catches that at publish instead of in production.
pub fn check(
    schema: &FormSchema,
    source: &str,
    known: &BTreeSet<String>,
) -> Result<BTreeSet<String>, ExprProblem> {
    let refs = references(source)?;
    for name in &refs {
        if !known.contains(name) {
            return Err(ExprProblem::UnknownReference(name.clone()));
        }
    }

    let answered = fully_answered(schema);
    let runtime = build_runtime(schema, &answered, &probe_meta());
    if let Ok(ast) = lower_source(source)
        && let Ok(value) = eval_ast(&runtime, &ast)
        && !matches!(value, Value::Bool(_))
    {
        return Err(ExprProblem::NotBoolean);
    }

    Ok(refs)
}

fn probe_meta() -> Meta<'static> {
    Meta {
        now: DateTime::from_timestamp(0, 0).unwrap_or_default(),
        email: "probe@example.com",
        opens_at: None,
        closes_at: None,
    }
}

/// A type-correct sentinel for every question, so the probe exercises the shape
/// of an expression rather than the emptiness of a fresh form.
fn fully_answered(schema: &FormSchema) -> AnswerMap {
    fields(schema)
        .filter_map(|field| {
            let answer = match &field.kind {
                FieldKind::ShortText { .. } => Answer::ShortText { value: "x".into() },
                FieldKind::LongText { .. } => Answer::LongText { value: "x".into() },
                FieldKind::Email {} => Answer::Email {
                    value: "a@b.co".into(),
                },
                FieldKind::Number { .. } => Answer::Number { value: 1.0 },
                FieldKind::Date { .. } => Answer::Date {
                    value: chrono::NaiveDate::from_ymd_opt(2000, 1, 1).unwrap_or_default(),
                },
                FieldKind::Checkbox {} => Answer::Checkbox { value: true },
                FieldKind::SingleSelect { options } => Answer::SingleSelect {
                    value: options.first().map(|o| o.id.clone()).unwrap_or_default(),
                },
                FieldKind::MultiSelect { options, .. } => Answer::MultiSelect {
                    value: options
                        .first()
                        .map(|o| vec![o.id.clone()])
                        .unwrap_or_default(),
                },
                FieldKind::File { .. } => Answer::File { value: Vec::new() },
                // Nothing to answer, so nothing to probe with.
                FieldKind::TextBlock { .. } => return None,
            };
            Some((field.id.clone(), answer))
        })
        .collect()
}

/// Every name an expression may legally use, i.e. every question's key-or-id.
/// A text block is left out, so a condition naming one is caught at publish
/// as "not a question" rather than silently reading an answer that never comes.
pub fn known_names(schema: &FormSchema) -> BTreeSet<String> {
    fields(schema)
        .filter(|f| f.kind.is_question())
        .map(|f| name_of(f).to_string())
        .collect()
}

pub fn fields(schema: &FormSchema) -> impl Iterator<Item = &Field> {
    schema.sections.iter().flat_map(|s| s.fields.iter())
}

/// Every expression in the document, with the JSON-Pointer-ish path the builder
/// uses to highlight it.
pub fn expressions(schema: &FormSchema) -> Vec<(String, &str)> {
    let mut out = Vec::new();
    for (s, section) in schema.sections.iter().enumerate() {
        if let Some(e) = &section.visible_if {
            out.push((format!("/sections/{s}/visible_if"), e.as_str()));
        }
        for (f, field) in section.fields.iter().enumerate() {
            if let Some(e) = &field.visible_if {
                out.push((format!("/sections/{s}/fields/{f}/visible_if"), e.as_str()));
            }
            if let Some(e) = &field.required_if {
                out.push((format!("/sections/{s}/fields/{f}/required_if"), e.as_str()));
            }
        }
    }
    for (r, rule) in schema.rules.iter().enumerate() {
        out.push((format!("/rules/{r}/expression"), rule.expression.as_str()));
    }
    out
}

/// Fields whose answer some expression reads. The participant page uses this to
/// decide which answers are worth an immediate round trip.
pub fn watched(schema: &FormSchema) -> BTreeSet<String> {
    let by_name: BTreeMap<&str, &str> = fields(schema)
        .map(|f| (name_of(f), f.id.as_str()))
        .collect();

    expressions(schema)
        .iter()
        .filter_map(|(_, source)| references(source).ok())
        .flatten()
        .filter_map(|name| by_name.get(name.as_str()).map(|id| id.to_string()))
        .collect()
}

/// Fields that gate themselves, directly or through other fields.
///
/// Rejected at publish not because evaluation diverges — without cascade it
/// cannot — but because such a question is unanswerable: it stays hidden until
/// somebody answers it, and it cannot be answered while hidden.
pub fn self_gating(schema: &FormSchema) -> BTreeSet<String> {
    let by_name: BTreeMap<&str, &str> = fields(schema)
        .map(|f| (name_of(f), f.id.as_str()))
        .collect();

    // id -> ids whose answers gate it
    let mut gates: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for section in &schema.sections {
        let from_section: BTreeSet<&str> = section
            .visible_if
            .as_deref()
            .and_then(|e| references(e).ok())
            .map(|refs| {
                refs.iter()
                    .filter_map(|n| by_name.get(n.as_str()).copied())
                    .collect()
            })
            .unwrap_or_default();

        for field in &section.fields {
            let mut deps = from_section.clone();
            if let Some(refs) = field.visible_if.as_deref().and_then(|e| references(e).ok()) {
                deps.extend(refs.iter().filter_map(|n| by_name.get(n.as_str()).copied()));
            }
            gates.insert(field.id.as_str(), deps);
        }
    }

    fields(schema)
        .filter(|f| reaches(&gates, f.id.as_str(), f.id.as_str(), &mut BTreeSet::new()))
        .map(|f| f.id.clone())
        .collect()
}

fn reaches<'a>(
    gates: &BTreeMap<&'a str, BTreeSet<&'a str>>,
    from: &'a str,
    target: &str,
    seen: &mut BTreeSet<&'a str>,
) -> bool {
    let Some(deps) = gates.get(from) else {
        return false;
    };
    for dep in deps {
        if *dep == target {
            return true;
        }
        if seen.insert(dep) && reaches(gates, dep, target, seen) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schema::{CURRENT_SCHEMA_VERSION, Choice, Pagination, Rule, Section};

    fn meta() -> Meta<'static> {
        Meta {
            now: DateTime::from_timestamp(1_760_000_000, 0).unwrap(),
            email: "ada@example.com",
            opens_at: None,
            closes_at: None,
        }
    }

    fn field(id: &str, key: Option<&str>, kind: FieldKind) -> Field {
        Field {
            id: id.into(),
            key: key.map(Into::into),
            label: "Q".into(),
            help: None,
            required: false,
            visible_if: None,
            required_if: None,
            kind,
        }
    }

    fn schema_of(fields: Vec<Field>) -> FormSchema {
        FormSchema {
            schema_version: CURRENT_SCHEMA_VERSION,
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

    #[test]
    fn a_hidden_section_with_no_questions_is_still_reported_hidden() {
        // The case `hidden` alone cannot express, and the one an author reaches
        // for first when building pages: a disclaimer with a title, a
        // description and nothing to answer.
        let mut s = schema_of(vec![field(
            "fld_aaaaaaaa",
            Some("gate"),
            FieldKind::Email {},
        )]);
        s.sections.push(Section {
            id: "sec_bbbbbbbb".into(),
            title: "Small print".into(),
            description: Some("Only if you are targeting Canada.".into()),
            visible_if: Some(r#"answers.gate == "yes""#.into()),
            continues_page: false,
            fields: Vec::new(),
        });

        let out = evaluate(&s, &answers(vec![]), &meta());
        assert!(out.hidden_sections.contains("sec_bbbbbbbb"));
        assert!(!out.hidden_sections.contains("sec_aaaaaaaa"));
    }

    #[test]
    fn a_section_hides_with_its_fields() {
        let mut s = schema_of(vec![field(
            "fld_aaaaaaaa",
            Some("gate"),
            FieldKind::Email {},
        )]);
        s.sections[0].visible_if = Some("false".into());

        let out = evaluate(&s, &answers(vec![]), &meta());
        assert!(out.hidden_sections.contains("sec_aaaaaaaa"));
        assert!(out.is_hidden("fld_aaaaaaaa"));
    }

    #[test]
    fn a_field_with_no_expression_is_visible() {
        let s = schema_of(vec![field("fld_aaaaaaaa", None, FieldKind::Email {})]);
        assert!(evaluate(&s, &answers(vec![]), &meta()).hidden.is_empty());
    }

    #[test]
    fn a_missing_controlling_answer_hides_rather_than_errors() {
        // `answers.gate == "yes"` is a *runtime error* in CEL when `gate` has no
        // answer, which is the normal state early in a form. It must read as
        // "not yet", not blow up.
        let mut gated = field("fld_bbbbbbbb", None, FieldKind::Email {});
        gated.visible_if = Some(r#"answers.gate == "yes""#.into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("gate"),
                FieldKind::ShortText { max_length: None },
            ),
            gated,
        ]);

        let out = evaluate(&s, &answers(vec![]), &meta());
        assert!(out.is_hidden("fld_bbbbbbbb"));
    }

    #[test]
    fn answering_the_gate_reveals_the_field() {
        let mut gated = field("fld_bbbbbbbb", None, FieldKind::Email {});
        gated.visible_if = Some(r#"answers.gate == "yes""#.into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("gate"),
                FieldKind::ShortText { max_length: None },
            ),
            gated,
        ]);

        let out = evaluate(
            &s,
            &answers(vec![(
                "fld_aaaaaaaa",
                Answer::ShortText {
                    value: "yes".into(),
                },
            )]),
            &meta(),
        );
        assert!(!out.is_hidden("fld_bbbbbbbb"));
    }

    #[test]
    fn a_select_compares_against_the_option_key_not_its_id() {
        let mut gated = field("fld_bbbbbbbb", None, FieldKind::Email {});
        gated.visible_if = Some(r#"answers.target == "yes""#.into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("target"),
                FieldKind::SingleSelect {
                    options: vec![
                        Choice {
                            id: "opt_aaaaaaaa".into(),
                            key: Some("yes".into()),
                            label: "Yes".into(),
                        },
                        Choice {
                            id: "opt_bbbbbbbb".into(),
                            key: Some("no".into()),
                            label: "No".into(),
                        },
                    ],
                },
            ),
            gated,
        ]);

        let out = evaluate(
            &s,
            &answers(vec![(
                "fld_aaaaaaaa",
                Answer::SingleSelect {
                    value: "opt_aaaaaaaa".into(),
                },
            )]),
            &meta(),
        );
        assert!(
            !out.is_hidden("fld_bbbbbbbb"),
            "the option's key should satisfy the condition"
        );
    }

    #[test]
    fn a_whole_number_answer_compares_equal_to_an_integer_literal() {
        // The bug that ruled out a browser evaluator: cellang derives equality,
        // so Int(50) != Double(50.0). A `== 50` against a whole-number question
        // must reach the Int arm or the condition is silently never true.
        let mut gated = field("fld_bbbbbbbb", None, FieldKind::Email {});
        gated.visible_if = Some("answers.headcount == 50".into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("headcount"),
                FieldKind::Number {
                    min: None,
                    max: None,
                    integer: true,
                },
            ),
            gated,
        ]);

        let out = evaluate(
            &s,
            &answers(vec![("fld_aaaaaaaa", Answer::Number { value: 50.0 })]),
            &meta(),
        );
        assert!(
            !out.is_hidden("fld_bbbbbbbb"),
            "50 must equal 50 for an integer question"
        );
    }

    #[test]
    fn a_hidden_section_hides_its_fields_even_when_their_own_condition_holds() {
        let mut always = field("fld_bbbbbbbb", None, FieldKind::Email {});
        always.visible_if = Some("true".into());
        let mut s = schema_of(vec![always]);
        s.sections[0].visible_if = Some("false".into());

        assert!(evaluate(&s, &answers(vec![]), &meta()).is_hidden("fld_bbbbbbbb"));
    }

    #[test]
    fn required_if_only_applies_to_a_visible_field() {
        let mut f = field("fld_bbbbbbbb", None, FieldKind::Email {});
        f.visible_if = Some("false".into());
        f.required_if = Some("true".into());
        let s = schema_of(vec![f]);

        let out = evaluate(&s, &answers(vec![]), &meta());
        assert!(out.is_hidden("fld_bbbbbbbb"));
        assert!(
            out.required.is_empty(),
            "a question nobody can see must not be required"
        );
    }

    #[test]
    fn a_question_with_no_required_if_is_not_reported_as_required() {
        // `eval_bool(None)` is true, because for `visible_if` no condition
        // means always shown. `required_if` reads the opposite way.
        let s = schema_of(vec![field("fld_aaaaaaaa", None, FieldKind::Email {})]);
        let mut with_logic = s.clone();
        with_logic.sections[0].fields[0].visible_if = Some("true".into());

        assert!(
            evaluate(&with_logic, &answers(vec![]), &meta())
                .required
                .is_empty()
        );
    }

    #[test]
    fn a_broken_required_if_does_not_make_a_question_mandatory() {
        let mut f = field("fld_bbbbbbbb", None, FieldKind::Email {});
        f.required_if = Some("answers.nope == 1".into());
        let s = schema_of(vec![f]);

        assert!(evaluate(&s, &answers(vec![]), &meta()).required.is_empty());
    }

    #[test]
    fn a_broken_rule_passes_rather_than_trapping_the_participant() {
        let mut s = schema_of(vec![field("fld_aaaaaaaa", None, FieldKind::Email {})]);
        s.rules.push(Rule {
            id: "rul_aaaaaaaa".into(),
            expression: "answers.nope > 5".into(),
            message: "must be bigger".into(),
            field: None,
        });

        assert!(evaluate(&s, &answers(vec![]), &meta()).issues.is_empty());
    }

    #[test]
    fn a_failing_rule_reports_against_its_field() {
        let mut s = schema_of(vec![field("fld_aaaaaaaa", None, FieldKind::Email {})]);
        s.rules.push(Rule {
            id: "rul_aaaaaaaa".into(),
            expression: "false".into(),
            message: "nope".into(),
            field: Some("fld_aaaaaaaa".into()),
        });

        let issues = evaluate(&s, &answers(vec![]), &meta()).issues;
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].path, "/fld_aaaaaaaa");
    }

    #[test]
    fn a_rule_against_a_hidden_field_is_skipped() {
        // Otherwise the participant page names a question that is not on screen.
        let mut f = field("fld_aaaaaaaa", None, FieldKind::Email {});
        f.visible_if = Some("false".into());
        let mut s = schema_of(vec![f]);
        s.rules.push(Rule {
            id: "rul_aaaaaaaa".into(),
            expression: "false".into(),
            message: "nope".into(),
            field: Some("fld_aaaaaaaa".into()),
        });

        assert!(evaluate(&s, &answers(vec![]), &meta()).issues.is_empty());
    }

    #[test]
    fn a_hidden_fields_answer_is_still_readable_by_other_expressions() {
        // Hiding does not cascade, which is what makes one pass enough.
        let mut hidden = field(
            "fld_aaaaaaaa",
            Some("gate"),
            FieldKind::ShortText { max_length: None },
        );
        hidden.visible_if = Some("false".into());
        let mut downstream = field("fld_bbbbbbbb", None, FieldKind::Email {});
        downstream.visible_if = Some(r#"answers.gate == "yes""#.into());
        let s = schema_of(vec![hidden, downstream]);

        let out = evaluate(
            &s,
            &answers(vec![(
                "fld_aaaaaaaa",
                Answer::ShortText {
                    value: "yes".into(),
                },
            )]),
            &meta(),
        );
        assert!(out.is_hidden("fld_aaaaaaaa"));
        assert!(
            !out.is_hidden("fld_bbbbbbbb"),
            "a hidden answer still feeds other conditions"
        );
    }

    #[test]
    fn has_distinguishes_unanswered_from_answered() {
        let mut f = field("fld_bbbbbbbb", None, FieldKind::Email {});
        f.visible_if = Some("has(answers.gate)".into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("gate"),
                FieldKind::ShortText { max_length: None },
            ),
            f,
        ]);

        assert!(evaluate(&s, &answers(vec![]), &meta()).is_hidden("fld_bbbbbbbb"));
        assert!(
            !evaluate(
                &s,
                &answers(vec![(
                    "fld_aaaaaaaa",
                    Answer::ShortText { value: "x".into() }
                )]),
                &meta()
            )
            .is_hidden("fld_bbbbbbbb")
        );
    }

    #[test]
    fn a_blank_answer_counts_as_unanswered() {
        let mut f = field("fld_bbbbbbbb", None, FieldKind::Email {});
        f.visible_if = Some("has(answers.gate)".into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("gate"),
                FieldKind::ShortText { max_length: None },
            ),
            f,
        ]);

        let out = evaluate(
            &s,
            &answers(vec![(
                "fld_aaaaaaaa",
                Answer::ShortText {
                    value: "   ".into(),
                },
            )]),
            &meta(),
        );
        assert!(out.is_hidden("fld_bbbbbbbb"));
    }

    #[test]
    fn references_finds_every_answer_it_reads() {
        let refs = references(r#"answers.a == "x" && (answers.b > 1 || has(answers.c))"#).unwrap();
        assert_eq!(
            refs,
            ["a", "b", "c"]
                .iter()
                .map(|s| s.to_string())
                .collect::<BTreeSet<_>>()
        );
    }

    #[test]
    fn an_unknown_reference_is_rejected() {
        let s = schema_of(vec![field("fld_aaaaaaaa", Some("a"), FieldKind::Email {})]);
        assert_eq!(
            check(&s, "answers.b", &known_names(&s)),
            Err(ExprProblem::UnknownReference("b".into()))
        );
    }

    #[test]
    fn an_expression_that_is_not_a_yes_no_question_is_rejected() {
        // cellang infers Bool for any equality, so this only shows up by
        // evaluating it -- and it would otherwise read as "hidden" forever.
        let s = schema_of(vec![field(
            "fld_aaaaaaaa",
            Some("trl"),
            FieldKind::Number {
                min: None,
                max: None,
                integer: true,
            },
        )]);
        assert_eq!(
            check(&s, "answers.trl + 1", &known_names(&s)),
            Err(ExprProblem::NotBoolean)
        );
    }

    #[test]
    fn a_genuine_condition_passes_the_probe() {
        let s = schema_of(vec![field(
            "fld_aaaaaaaa",
            Some("trl"),
            FieldKind::Number {
                min: None,
                max: None,
                integer: true,
            },
        )]);
        assert!(check(&s, "answers.trl >= 6", &known_names(&s)).is_ok());
    }

    #[test]
    fn a_malformed_expression_is_rejected() {
        assert!(matches!(
            references("answers.a >="),
            Err(ExprProblem::Malformed(_))
        ));
    }

    #[test]
    fn a_field_that_gates_itself_is_found() {
        let mut f = field(
            "fld_aaaaaaaa",
            Some("self"),
            FieldKind::ShortText { max_length: None },
        );
        f.visible_if = Some(r#"answers.self == "x""#.into());
        let s = schema_of(vec![f]);

        assert!(self_gating(&s).contains("fld_aaaaaaaa"));
    }

    #[test]
    fn a_pair_that_gates_each_other_is_found() {
        let mut a = field(
            "fld_aaaaaaaa",
            Some("a"),
            FieldKind::ShortText { max_length: None },
        );
        a.visible_if = Some(r#"answers.b == "x""#.into());
        let mut b = field(
            "fld_bbbbbbbb",
            Some("b"),
            FieldKind::ShortText { max_length: None },
        );
        b.visible_if = Some(r#"answers.a == "x""#.into());

        let found = self_gating(&schema_of(vec![a, b]));
        assert!(found.contains("fld_aaaaaaaa") && found.contains("fld_bbbbbbbb"));
    }

    #[test]
    fn a_forward_reference_is_not_self_gating() {
        // Legal: order does not matter without cascade.
        let mut first = field("fld_aaaaaaaa", Some("a"), FieldKind::Email {});
        first.visible_if = Some(r#"answers.b == "x""#.into());
        let second = field(
            "fld_bbbbbbbb",
            Some("b"),
            FieldKind::ShortText { max_length: None },
        );

        assert!(self_gating(&schema_of(vec![first, second])).is_empty());
    }

    #[test]
    fn watched_reports_ids_not_keys() {
        // The participant page holds answers by id, so that is what it needs.
        let mut gated = field("fld_bbbbbbbb", None, FieldKind::Email {});
        gated.visible_if = Some(r#"answers.gate == "yes""#.into());
        let s = schema_of(vec![
            field(
                "fld_aaaaaaaa",
                Some("gate"),
                FieldKind::ShortText { max_length: None },
            ),
            gated,
        ]);

        assert_eq!(
            watched(&s),
            ["fld_aaaaaaaa".to_string()]
                .into_iter()
                .collect::<BTreeSet<_>>()
        );
    }

    #[test]
    fn a_form_without_logic_is_trivial_and_evaluates_to_nothing() {
        let s = schema_of(vec![field("fld_aaaaaaaa", None, FieldKind::Email {})]);
        assert!(is_trivial(&s));
        let out = evaluate(&s, &answers(vec![]), &meta());
        assert!(out.hidden.is_empty() && out.required.is_empty() && out.issues.is_empty());
    }
}
