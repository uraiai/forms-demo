// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * The cards an agent can put in the chat, and what each one is told.
 *
 * This is one half of a contract nothing checks: `ob-urai-lib/display.ts` is
 * the other, and the names and props here must match it.
 *
 * Every value here arrived as model output relayed through Urai, so
 * each reader below is a parse rather than a cast. Props carry ids and never
 * data -- a card fetches what it shows with the viewer's own credential -- so
 * the whole job of this module is to turn an untrusted object into ids that
 * are safe to put in a path, or into nothing.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Field ids are minted as `fld_<suffix>`; the server enforces url-safe characters. */
const FIELD_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export const MAX_FORMS = 20;
export const MAX_RESPONSES = 50;
export const MAX_FIELDS = 100;
export const MAX_CAPTION = 120;

export function uuid(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

export function fieldId(value: unknown): string | null {
  return typeof value === "string" && FIELD_ID.test(value) ? value : null;
}

/** The valid entries of a list, de-duplicated and capped. Junk is dropped, not fatal. */
function list(value: unknown, parse: (v: unknown) => string | null, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out = new Set<string>();
  for (const item of value) {
    const parsed = parse(item);
    if (parsed) out.add(parsed);
    if (out.size >= max) break;
  }
  return [...out];
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? Math.min(value, 999)
    : 0;
}

export type FormCardProps = { formId: string };
export type FormListProps = { formIds: string[] };
export type FormOutlineProps = { formId: string; highlight: string[]; removed: number };
export type ResponseListProps = { formId: string; submissionIds: string[]; caption: string | null };
export type QuestionStatsProps = { formId: string; fieldId: string };
export type BoardCardProps = { projectId: string; cardId: string };
export type AnswersSavedProps = { fieldIds: string[] };

export function parseFormCard(p: Record<string, unknown>): FormCardProps | null {
  const formId = uuid(p.formId);
  return formId ? { formId } : null;
}

export function parseFormList(p: Record<string, unknown>): FormListProps | null {
  const formIds = list(p.formIds, uuid, MAX_FORMS);
  return formIds.length ? { formIds } : null;
}

export function parseFormOutline(p: Record<string, unknown>): FormOutlineProps | null {
  const formId = uuid(p.formId);
  if (!formId) return null;
  return { formId, highlight: list(p.highlight, fieldId, MAX_FIELDS), removed: count(p.removed) };
}

export function parseResponseList(p: Record<string, unknown>): ResponseListProps | null {
  const formId = uuid(p.formId);
  const submissionIds = list(p.submissionIds, uuid, MAX_RESPONSES);
  if (!formId || !submissionIds.length) return null;
  // The one free-text prop anywhere: the model's own sentence, equivalent to
  // the reply above it. React escapes it; the cap keeps it a caption.
  const caption =
    typeof p.caption === "string" && p.caption.trim()
      ? p.caption.trim().slice(0, MAX_CAPTION)
      : null;
  return { formId, submissionIds, caption };
}

export function parseQuestionStats(p: Record<string, unknown>): QuestionStatsProps | null {
  const formId = uuid(p.formId);
  const field = fieldId(p.fieldId);
  return formId && field ? { formId, fieldId: field } : null;
}

export function parseBoardCard(p: Record<string, unknown>): BoardCardProps | null {
  const projectId = uuid(p.projectId);
  const cardId = uuid(p.cardId);
  return projectId && cardId ? { projectId, cardId } : null;
}

export function parseAnswersSaved(p: Record<string, unknown>): AnswersSavedProps | null {
  const fieldIds = list(p.fieldIds, fieldId, MAX_FIELDS);
  return fieldIds.length ? { fieldIds } : null;
}

/** Paths into the app, built from ids that have already been parsed. Nothing else builds a card's link. */
export const paths = {
  builder: (formId: string, field?: string) =>
    `/app/forms/${formId}${field ? `?field=${encodeURIComponent(field)}` : ""}`,
  responses: (formId: string) => `/app/forms/${formId}/responses`,
  response: (formId: string, submissionId: string) =>
    `/app/forms/${formId}/responses/${submissionId}`,
  analytics: (formId: string) => `/app/forms/${formId}/analytics`,
  invites: (formId: string) => `/app/forms/${formId}/invites`,
  preview: (formId: string) => `/preview/${formId}`,
  ask: (formId: string) => `/app/ask?form=${formId}`,
  board: (projectId: string, cardId: string) => `/app/projects/${projectId}?card=${cardId}`,
  question: (field: string) => `/f?q=${encodeURIComponent(field)}`,
};
