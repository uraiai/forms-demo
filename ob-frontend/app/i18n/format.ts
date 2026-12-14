// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * The few formatters that need a decision rather than a direct `intl.*` call.
 *
 * Everything else — dates, plain numbers, percentages, lists — goes straight
 * through `useIntl()` at the call site. These exist because the codebase had
 * hand-rolled versions that were wrong for French in ways a locale argument
 * alone does not fix.
 */
import type { IntlShape } from "react-intl";

/**
 * A compact duration: `3m`, `2h`, `5d` in English; `3min`, `2 h`, `5 j` in French.
 *
 * Replaces two near-duplicate hand-rolled formatters — `dwell()` in
 * `board-edit.ts` and `humanise()` in `project-settings.tsx` — which used
 * different unit sets and hardcoded the English abbreviations.
 *
 * `Intl.NumberFormat` with narrow units, not `Intl.RelativeTimeFormat`:
 * relative time renders "il y a 3 heures", which is prose, and these appear as
 * a badge in the corner of a card. Not `Intl.DurationFormat` either — Node has
 * it but Chrome only from 129, so SSR would render and hydration would throw.
 */
export function formatDuration(intl: IntlShape, seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return unit(intl, Math.floor(s), "second");
  if (s < 3600) return unit(intl, Math.floor(s / 60), "minute");
  if (s < 86_400) return unit(intl, Math.floor(s / 3600), "hour");
  return unit(intl, Math.floor(s / 86_400), "day");
}

/** How long ago, for a card badge. Under a minute reads as words, not `0s`. */
export function formatSince(intl: IntlShape, iso: string, now = Date.now()): string {
  const seconds = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  return seconds < 60
    ? intl.formatMessage({ id: "time.justNow" })
    : formatDuration(intl, seconds);
}

function unit(
  intl: IntlShape,
  value: number,
  u: "second" | "minute" | "hour" | "day",
): string {
  return intl.formatNumber(value, { style: "unit", unit: u, unitDisplay: "narrow" });
}

/**
 * A file size.
 *
 * The old version hardcoded `MB` and used `.toFixed(1)`, so French rendered
 * `1.5 MB` where it wants `1,5 Mo` — the separator *and* the unit name were
 * wrong, and only ICU knows the second.
 *
 * Deliberately divided by 1000, not 1024. `Intl` has no `kibibyte`, so the old
 * code was labelling 1024-based values with SI names — `1.5 MB` for what is
 * really 1.5 MiB. Since the label now comes from ICU, the arithmetic is made to
 * match it rather than the other way round. Displayed sizes shift slightly, and
 * they are now correct.
 */
export function formatBytes(intl: IntlShape, bytes: number): string {
  if (bytes < 1000) {
    return intl.formatNumber(bytes, { style: "unit", unit: "byte", unitDisplay: "short" });
  }
  if (bytes < 1_000_000) {
    return intl.formatNumber(Math.round(bytes / 1000), {
      style: "unit",
      unit: "kilobyte",
      unitDisplay: "short",
    });
  }
  return intl.formatNumber(bytes / 1_000_000, {
    style: "unit",
    unit: "megabyte",
    unitDisplay: "short",
    maximumFractionDigits: 1,
  });
}
