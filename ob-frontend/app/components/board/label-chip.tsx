// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { cn } from "~/lib/utils";
import type { LabelColor, ProjectLabel } from "~/lib/types";

/**
 * Tailwind cannot see a class built at runtime, so the palette is spelled out.
 *
 * Keyed by `string` rather than `LabelColor` on purpose: the colour arrives from
 * the service, and a token added there before this file knows about it should
 * fall back to grey rather than render an undefined class.
 */
export const LABEL_CLASS: Record<string, string> = {
  gray: "bg-neutral-500/15 text-neutral-700 dark:text-neutral-300",
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  orange: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  green: "bg-green-500/15 text-green-700 dark:text-green-300",
  teal: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
  blue: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  indigo: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
  purple: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
  pink: "bg-pink-500/15 text-pink-700 dark:text-pink-300",
};

/** The same palette solid rather than tinted, for a colour picker's swatch. */
export const SWATCH_CLASS: Record<string, string> = {
  gray: "bg-neutral-500",
  red: "bg-red-500",
  orange: "bg-orange-500",
  amber: "bg-amber-500",
  green: "bg-green-500",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  indigo: "bg-indigo-500",
  purple: "bg-purple-500",
  pink: "bg-pink-500",
};

/**
 * Mirrors `domain::pipeline::LABEL_COLORS`, and through it the CHECK on
 * `project_labels.color` -- which is what actually refuses an unknown token.
 * This list only decides what a picker offers and in what order.
 */
export const LABEL_COLORS: LabelColor[] = [
  "gray", "red", "orange", "amber", "green",
  "teal", "blue", "indigo", "purple", "pink",
];

/**
 * A stable colour for a column, off the same palette.
 *
 * Derived rather than stored: it is a visual handle for picking a folded lane
 * out of a row of chips, not something anyone chose and not data any other
 * screen means anything by. Keyed off the id so it survives a rename and a
 * reorder -- keying off position would reshuffle every colour on a drag, which
 * is exactly when somebody is looking at them.
 *
 * Grey is left out. It is a fine choice for a tag somebody deliberately picked
 * it for, and a wasted draw for a colour whose only job is telling one chip
 * from another.
 */
export function stageColor(stageId: string): LabelColor {
  const palette = LABEL_COLORS.filter((color) => color !== "gray");
  let hash = 0;
  for (let index = 0; index < stageId.length; index += 1) {
    hash = (hash * 31 + stageId.charCodeAt(index)) | 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

/**
 * One tag, rendered the same way everywhere it appears. A tag's name is written
 * by a member, so it is shown verbatim and never translated -- the same rule
 * stage names follow.
 */
export function LabelChip({
  label,
  className,
}: {
  label: Pick<ProjectLabel, "name" | "color">;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "rounded px-1.5 py-0.5 text-[10px] font-medium",
        LABEL_CLASS[label.color] ?? LABEL_CLASS.gray,
        className,
      )}
    >
      {label.name}
    </span>
  );
}
