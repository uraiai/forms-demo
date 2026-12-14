// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useIntl } from "react-intl";

/**
 * A timestamp, in the reader's chosen language.
 *
 * `suppressHydrationWarning` is still required, and for a reason the app locale
 * does **not** fix: the server runs in UTC and the browser in the reader's own
 * zone, so at 23:30 UTC this renders `6 Sep` on the server and `7 Sep` in
 * Paris. Locale is only half the input to a formatted date; time zone is the
 * other half, and nothing here knows the browser's until it is running in it.
 *
 * (Before this was translated the same attribute was here for a different
 * reason — the server formatting in the server's locale. That reason is gone;
 * this one is not. Do not remove it.)
 *
 * The machine-readable value goes on `dateTime`, which does not vary.
 */
export function Timestamp({
  iso,
  format = "short",
  fallback = "—",
}: {
  iso: string | null;
  /** `short` for a scannable column, `full` for a detail view. */
  format?: "short" | "full";
  fallback?: string;
}) {
  const intl = useIntl();
  if (!iso) return <>{fallback}</>;

  const text =
    format === "full"
      ? intl.formatDate(iso, { dateStyle: "medium", timeStyle: "short" })
      : intl.formatDate(iso, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });

  return (
    <time dateTime={iso} suppressHydrationWarning>
      {text}
    </time>
  );
}
