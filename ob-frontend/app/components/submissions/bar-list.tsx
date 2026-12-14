// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useIntl } from "react-intl";

import type { DistributionBar } from "~/lib/types";

/**
 * The one chart shape this app uses: a horizontal bar per category, sorted by
 * magnitude, with the value written next to it.
 *
 * Deliberately a single series in a single hue. These charts answer "how many",
 * not "which group" — a palette here would encode nothing, and the app's theme
 * is monochrome by design. Identity is carried by the row label, never by
 * colour alone, so the chart survives being printed, screenshotted, or read by
 * someone who cannot distinguish the fill from the track.
 *
 * Bar length is relative to the largest bar, which is what makes small
 * differences legible; the percentage is relative to `total`, which is the
 * number of people the question could have been answered by. For a
 * multi-select those two disagree on purpose — several options per person means
 * the percentages sum past 100, and each one still reads as "share of
 * respondents who picked this".
 */
export function BarList({
  bars,
  total,
  empty,
}: {
  bars: DistributionBar[];
  total: number;
  empty?: string;
}) {
  const intl = useIntl();

  if (bars.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {empty ?? intl.formatMessage({ id: "analytics.noAnswers" })}
      </p>
    );
  }

  const max = Math.max(...bars.map((b) => b.n), 1);

  return (
    <ul className="space-y-2.5">
      {bars.map((bar) => {
        const share = total > 0 ? bar.n / total : 0;
        return (
          <li key={bar.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
            <span className="truncate text-sm" title={bar.label}>
              {bar.label}
            </span>
            <span className="text-sm tabular-nums text-muted-foreground">
              {bar.n}
              {total > 0 ? (
                <span className="ml-1.5 text-xs">
                  {intl.formatNumber(share, { style: "percent", maximumFractionDigits: 0 })}
                </span>
              ) : null}
            </span>
            <div
              className="col-span-2 h-2 rounded-[4px] bg-muted"
              title={intl.formatMessage({ id: "analytics.barTitle" }, { label: bar.label, n: bar.n, total })}
            >
              <div
                className="h-full rounded-[4px] bg-foreground/80"
                style={{ width: `${Math.max((bar.n / max) * 100, bar.n > 0 ? 2 : 0)}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A single proportion — one funnel stage, or how far a question got through the
 * people who reached it. The number is always written out, so the bar is a
 * second reading of the value rather than the only one.
 */
export function Meter({
  label,
  value,
  of,
  note,
}: {
  label: string;
  value: number;
  of: number;
  note?: string;
}) {
  const intl = useIntl();
  const share = of > 0 ? (value / of) * 100 : 0;

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {value}
          {note ? <span className="ml-1.5 text-xs">{note}</span> : null}
        </span>
      </div>
      <div className="h-2 rounded-[4px] bg-muted" title={intl.formatMessage({ id: "analytics.meterTitle" }, { value, of })}>
        <div
          className="h-full rounded-[4px] bg-foreground/80"
          style={{ width: `${Math.max(share, value > 0 ? 2 : 0)}%` }}
        />
      </div>
    </div>
  );
}
