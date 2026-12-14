// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { Link } from "react-router";

import { cn } from "~/lib/utils";

/**
 * A segmented control whose segments are links.
 *
 * The selected segment is a raised white surface on a muted track, so the group
 * reads as one control rather than as several separately-bordered buttons --
 * which is what the forms list and the responses table each used to draw, in
 * two slightly different ways.
 *
 * The track's 10px radius is the segment's 8px plus the 2px of padding between
 * them. Concentric, or the corners fight.
 */
export function SegmentedGroup({ children }: { children: ReactNode }) {
  return (
    <div className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5">{children}</div>
  );
}

export function SegmentedLink({
  to,
  label,
  count,
  active,
}: {
  to: string;
  label: string;
  /** Omitted where there is nothing to count. */
  count?: number;
  active: boolean;
}) {
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex items-center gap-2 rounded-md px-3 py-1 text-sm transition-[background-color,box-shadow,color] duration-150 ease-out",
        active
          ? "bg-background font-medium shadow-[var(--shadow-border)]"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
      {count === undefined ? null : (
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
      )}
    </Link>
  );
}
