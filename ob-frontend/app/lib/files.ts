// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { Attachment } from "./types";

/** Attachment id to its metadata, which is how a file answer becomes readable:
 *  the answer stores ids, and every payload that can contain one ships the
 *  matching metadata alongside. */
export function fileIndex(attachments: Attachment[]): Map<string, Attachment> {
  return new Map(attachments.map((a) => [a.id, a]));
}

/**
 * Sizes as a person would say them, for the **participant** side only.
 *
 * The participant pages are deliberately not translated, so they keep this
 * plain English formatter. The team side uses `formatBytes` in `~/i18n/format`,
 * which asks `Intl` for the unit name — French says `Mo`, not `MB`, and that is
 * not something a locale argument to `toFixed` could ever produce.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
