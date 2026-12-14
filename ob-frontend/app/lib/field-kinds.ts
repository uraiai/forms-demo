// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { Field, FieldKind } from "./generated/schema";

/**
 * The palette offered by the builder, in the order it is shown.
 *
 * Types only. The words live in the catalogue (`~/i18n/labels`, `FIELD_KIND`),
 * because this is module scope and has no `intl` to ask.
 */
export const FIELD_KINDS = [
  { type: "short_text" },
  { type: "long_text" },
  { type: "email" },
  { type: "number" },
  { type: "date" },
  { type: "single_select" },
  { type: "multi_select" },
  { type: "checkbox" },
  { type: "file" },
  // Last, and not a question: words for participants to read between them.
  { type: "text_block" },
] as const;

export type FieldType = (typeof FIELD_KINDS)[number]["type"];


export function hasOptions(field: Field): field is Field & {
  type: "single_select" | "multi_select";
} {
  return field.type === "single_select" || field.type === "multi_select";
}

/**
 * Defaults for a newly added field. Exhaustive by construction: adding a variant
 * in Rust regenerates `FieldKind` and TypeScript flags this switch, which is the
 * whole reason the types are generated rather than hand-written.
 */
export function defaultKind(type: FieldType): FieldKind {
  switch (type) {
    case "short_text":
      return { type, max_length: null };
    case "long_text":
      return { type, max_length: null };
    case "email":
      return { type };
    case "number":
      return { type, min: null, max: null, integer: false };
    case "date":
      return { type, min: null, max: null };
    case "single_select":
      return { type, options: [] };
    case "multi_select":
      return { type, options: [], min_selected: null, max_selected: null };
    case "checkbox":
      return { type };
    case "file":
      return { type, accept: [], max_size_bytes: null, max_files: 1 };
    case "text_block":
      return { type, body: "" };
  }
}

/**
 * False for a text block: it sits among the questions but asks nothing, so it
 * has no answer, no required marker and no name a condition can read. Mirrors
 * `FieldKind::is_question` in ob-service.
 */
export function isQuestion(field: Field): boolean {
  return field.type !== "text_block";
}

/**
 * What to call a field in a list of them -- the outline, a chat card. A
 * question is its label; a text block has none, so it is its opening words,
 * with the markdown punctuation that would read as noise stripped.
 */
export function fieldTitle(field: Field): string {
  if (field.type !== "text_block") return field.label;
  const firstLine = field.body.split("\n").find((line) => line.trim() !== "") ?? "";
  return firstLine
    .replace(/\]\([^)]*\)/g, "]") // a link keeps its text, loses its URL
    .replace(/[#>*_`~[\]]/g, "")
    .trim();
}
