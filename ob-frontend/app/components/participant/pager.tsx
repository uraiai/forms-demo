// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "~/components/ui/button";
import { pagesOf, resolvePage, shownPages, type Page } from "~/lib/pages";
import type { FormSchema } from "~/lib/types";

/**
 * Where the participant is in a paged form.
 *
 * The page list is recomputed from the schema and the server's hidden sets on
 * every render, so a condition that reveals a page adds it immediately. What
 * is remembered is only *which* page was asked for, by section id; the current
 * page falls forward if that one has just emptied.
 */
export function usePager(
  schema: FormSchema,
  hidden: Set<string>,
  hiddenSections: Set<string>,
  resume?: string | null,
) {
  const pages = useMemo(
    () => pagesOf(schema, hidden, hiddenSections),
    [schema, hidden, hiddenSections],
  );
  const shown = useMemo(() => shownPages(pages), [pages]);

  const [wanted, setWanted] = useState<string | null>(resume ?? null);
  const currentId = resolvePage(pages, wanted);
  const index = Math.max(
    0,
    shown.findIndex((page) => page.id === currentId),
  );

  const goTo = useCallback((id: string) => {
    setWanted(id);
    // A page change is a new screen, not a scroll position carried over.
    window.scrollTo({ top: 0 });
  }, []);

  /**
   * Steps relative to a page *by id*, not by the index it had when the button
   * was pressed: an answer may have added or removed pages in between.
   */
  const goRelative = useCallback(
    (delta: number, from?: string) => {
      const at = shown.findIndex((page) => page.id === (from ?? currentId));
      const target = shown[Math.min(Math.max(at + delta, 0), shown.length - 1)];
      if (target) goTo(target.id);
    },
    [shown, currentId, goTo],
  );

  return {
    /** The page being shown, or undefined when the whole form is hidden. */
    current: shown[index] as Page | undefined,
    currentId,
    pages,
    shown,
    index,
    total: shown.length,
    isFirst: index === 0,
    isLast: index >= shown.length - 1,
    goTo,
    goRelative,
  };
}

/** "Step 3 of 6", with a bar. Absent when there is only one page to be on. */
export function PageProgress({ index, total }: { index: number; total: number }) {
  if (total < 2) return null;
  const pct = Math.round(((index + 1) / total) * 100);
  return (
    <div className="mb-6">
      <div className="text-muted-foreground mb-2 flex items-baseline justify-between text-xs">
        <span>
          Step {index + 1} of {total}
        </span>
        {/* The total can change as answers reveal or hide pages. That is
            honest; a fixed total would be a lie to anyone whose conditions
            take half the form away. */}
        <span>{pct}%</span>
      </div>
      <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
        <div
          className="bg-primary h-full rounded-full transition-[width] duration-300"
          style={{ width: `${pct}%` }}
          role="progressbar"
          aria-valuenow={index + 1}
          aria-valuemin={1}
          aria-valuemax={total}
          aria-label={`Step ${index + 1} of ${total}`}
        />
      </div>
    </div>
  );
}

/**
 * Back and Next, with whatever ends the form in the Next slot on the last
 * page. Next never validates and never refuses: submit is the only gate, so
 * somebody who has to go and look something up can walk the rest of the form
 * and come back.
 */
export function PageNav({
  isFirst,
  isLast,
  busy,
  onBack,
  onNext,
  children,
}: {
  isFirst: boolean;
  isLast: boolean;
  /** Waiting on the save that decides what the next page contains. */
  busy?: boolean;
  onBack: () => void;
  onNext: () => void;
  /** The submit control, shown in place of Next on the last page. */
  children?: React.ReactNode;
}) {
  return (
    <div className="mt-10 flex items-center justify-between gap-3 border-t pt-6">
      <Button variant="outline" onClick={onBack} disabled={isFirst}>
        <ChevronLeft className="size-4" />
        Back
      </Button>
      {isLast ? (
        children
      ) : (
        <Button onClick={onNext} disabled={busy}>
          {busy ? "Saving…" : "Next"}
          <ChevronRight className="size-4" />
        </Button>
      )}
    </div>
  );
}

/**
 * Moves focus to the top of the page being shown.
 *
 * Without it, changing page leaves a screen-reader user where the Next button
 * was -- at the bottom of a document whose content has silently been replaced.
 */
export function usePageHeading(pageId: string | null) {
  const ref = useRef<HTMLHeadingElement>(null);
  // Seeded with the first page, so arriving on the form does not yank focus
  // off the top of it. Only a *change* of page moves anybody.
  const seen = useRef<string | null>(pageId);

  useEffect(() => {
    if (!pageId || seen.current === pageId) return;
    seen.current = pageId;
    ref.current?.focus();
  }, [pageId]);

  return ref;
}
