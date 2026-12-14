// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { FileText } from "lucide-react";
import { FormattedMessage } from "react-intl";

import { cn } from "~/lib/utils";
import type { ResponseMatch } from "~/lib/types";

/**
 * What a hit in the responses half looks like, wherever it is drawn.
 *
 * The search page, the responses table and the board all show the same thing --
 * which document matched, and the passage that did -- so they draw it with the
 * same component rather than three that drift.
 *
 * Passages come back whole and unmarked: the service does no highlighting, and
 * inventing some here would mean re-finding the term in text that a *ranked*
 * index chose, which can match a passage that does not contain the literal
 * string at all. An emphasis that is right most of the time is worse than none.
 */
export function DocumentMatch({
  match,
  /** At most this many passages per document; the rest are counted. */
  limit = 2,
  className,
}: {
  match: ResponseMatch;
  limit?: number;
  className?: string;
}) {
  const shown = match.passages.slice(0, limit);
  const hidden = match.passages.length - shown.length;

  return (
    <div className={cn("min-w-0 text-sm", className)}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <FileText className="size-3.5 shrink-0" strokeWidth={1.5} />
        <span className="truncate" title={match.document.name}>
          {match.document.name}
        </span>
      </p>
      {shown.map((passage) => (
        <blockquote
          key={passage.seq}
          className="mt-1 border-s-2 border-border ps-2.5 text-muted-foreground"
        >
          <span className="line-clamp-3">{passage.content}</span>
          {passage.reference ? (
            <cite className="mt-0.5 block text-xs not-italic opacity-70">
              {passage.reference}
            </cite>
          ) : null}
        </blockquote>
      ))}
      {hidden > 0 ? (
        <p className="mt-1 ps-2.5 text-xs text-muted-foreground">
          <FormattedMessage id="search.morePassages" values={{ n: hidden }} />
        </p>
      ) : null}
    </div>
  );
}

/**
 * Why the responses half found nothing -- which is two different sentences.
 *
 * `available: false` means this deployment has no response index at all and
 * nothing was ever pushed to one. `available: true` with no results means the
 * search ran and matched nothing. Collapsing them tells somebody their
 * documents do not mention a thing their documents mention, so every surface
 * that can show an empty responses half shows this instead.
 *
 * Returns null when there *are* results: there is nothing to explain.
 */
export function ResponsesNote({
  available,
  searched,
  results,
  className,
}: {
  available: boolean;
  searched: ("forms" | "responses")[];
  results: number;
  className?: string;
}) {
  if (results > 0) return null;

  const id = !searched.includes("responses")
    ? "search.responses.notSearched"
    : available
      ? "search.responses.none"
      : "search.responses.unavailable";

  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      <FormattedMessage id={id} />
    </p>
  );
}
