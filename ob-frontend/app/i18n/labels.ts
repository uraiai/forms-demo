// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Message ids for the enums the API returns raw.
 *
 * These values used to reach the screen unmediated — `form.status` printed
 * `published`, and `card-panel.tsx` de-snake-cased `in_progress` into
 * "in progress" with a `.replace()`. So there was no English string to
 * translate; there was no string at all.
 *
 * Every map is keyed by the real union from `~/lib/types`, not by `string`, so
 * when ob-service grows a status and the types regenerate, this file stops
 * compiling instead of quietly rendering a raw enum value again.
 *
 * Collecting them here also settles a disagreement: the participant lifecycle
 * was labelled three ways in English ("In progress", "Filling it in", "in
 * progress") across three files. One concept, one id, one French word.
 */
import type { en } from "./en";
import type {
  Form,
  Invitation,
  LifecycleStatus,
  Me,
  Priority,
  StageKind,
} from "~/lib/types";

export type MessageId = keyof typeof en;

export const FORM_STATUS: Record<Form["status"], MessageId> = {
  draft: "enum.formStatus.draft",
  published: "enum.formStatus.published",
  closed: "enum.formStatus.closed",
};

export const INVITATION_STATUS: Record<Invitation["status"], MessageId> = {
  pending: "enum.invitationStatus.pending",
  opened: "enum.invitationStatus.opened",
  submitted: "enum.invitationStatus.submitted",
  revoked: "enum.invitationStatus.revoked",
};

export const SUBMISSION_STATUS: Record<"in_progress" | "submitted", MessageId> = {
  in_progress: "enum.submissionStatus.in_progress",
  submitted: "enum.submissionStatus.submitted",
};

export const LIFECYCLE: Record<LifecycleStatus, MessageId> = {
  invited: "enum.lifecycle.invited",
  in_progress: "enum.lifecycle.in_progress",
  submitted: "enum.lifecycle.submitted",
  revoked: "enum.lifecycle.revoked",
};

export const LIFECYCLE_HELP: Record<LifecycleStatus, MessageId> = {
  invited: "enum.lifecycleHelp.invited",
  in_progress: "enum.lifecycleHelp.in_progress",
  submitted: "enum.lifecycleHelp.submitted",
  revoked: "enum.lifecycleHelp.revoked",
};

export const PRIORITY: Record<Priority, MessageId> = {
  none: "enum.priority.none",
  low: "enum.priority.low",
  medium: "enum.priority.medium",
  high: "enum.priority.high",
  urgent: "enum.priority.urgent",
};

export const ROLE: Record<Me["role"], MessageId> = {
  admin: "enum.role.admin",
  member: "enum.role.member",
};

export const STAGE_KIND: Record<StageKind, MessageId> = {
  system: "enum.stageKind.system",
  manual: "enum.stageKind.manual",
};

/**
 * Question types. Keyed by `string` rather than a union on purpose: the
 * builder's `labelForType` takes whatever the stored document holds, which may
 * name a type a later version of the schema removed.
 */
export const FIELD_KIND: Record<string, MessageId | undefined> = {
  short_text: "fieldKind.short_text",
  long_text: "fieldKind.long_text",
  email: "fieldKind.email",
  number: "fieldKind.number",
  date: "fieldKind.date",
  single_select: "fieldKind.single_select",
  multi_select: "fieldKind.multi_select",
  checkbox: "fieldKind.checkbox",
  file: "fieldKind.file",
  text_block: "fieldKind.text_block",
};

/** Why an address was skipped. Codes come from the service, so `string`-keyed. */
export const INVITE_SKIP_REASON: Record<string, MessageId | undefined> = {
  already_invited: "invites.reason.already_invited",
  not_an_email: "invites.reason.not_an_email",
  suppressed: "invites.reason.suppressed",
};
