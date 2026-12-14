// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { ArrowRight } from "lucide-react";

import { fieldLabel, isBlank, issueField, pageOfField, pageTitle, shownPages, type Page } from "~/lib/pages";
import type { Answer, FormSchema, SchemaIssue } from "~/lib/types";

/**
 * What submit came back with, and how to get to it.
 *
 * Submit is the only gate a paged form has, so on a long one most of its
 * issues are about questions the participant cannot currently see. They are
 * grouped by page and each group jumps. It renders on whatever page they
 * navigate to, so the jump is never one-way.
 */
export function IssueSummary({
  issues,
  schema,
  pages,
  answers,
  onJump,
}: {
  issues: SchemaIssue[];
  schema: FormSchema;
  pages: Page[];
  answers: Record<string, Answer>;
  /** Absent on a single-page form, where there is nowhere to jump to. */
  onJump?: (pageId: string) => void;
}) {
  // An entry whose question has since been answered is dropped: a list that
  // goes on demanding something already supplied is worse than no list.
  const open = issues.filter((issue) => {
    const fieldId = issueField(issue.path);
    return !fieldId || isBlank(answers[fieldId]);
  });
  if (open.length === 0) return null;

  const order = shownPages(pages).map((page) => page.id);
  const groups = new Map<string, { page: Page; issues: SchemaIssue[] }>();
  // Issues about the form rather than a question -- a failed rule with no
  // field, a closed form -- sit above the groups, unattached to any page.
  const loose: SchemaIssue[] = [];

  for (const issue of open) {
    const fieldId = issueField(issue.path);
    const page = fieldId ? pageOfField(pages, fieldId) : undefined;
    if (!page) {
      loose.push(issue);
      continue;
    }
    const group = groups.get(page.id) ?? { page, issues: [] };
    group.issues.push(issue);
    groups.set(page.id, group);
  }

  const sorted = [...groups.values()].sort(
    (a, b) => order.indexOf(a.page.id) - order.indexOf(b.page.id),
  );

  return (
    <div className="border-destructive/50 bg-destructive/5 mb-6 rounded-md border p-4 text-sm">
      <p className="font-medium">Please check these answers</p>

      {loose.length > 0 ? (
        <ul className="text-muted-foreground mt-2 space-y-1">
          {loose.map((issue, i) => (
            <li key={i}>{issue.message}</li>
          ))}
        </ul>
      ) : null}

      {sorted.map(({ page, issues: theirs }) => (
        <div key={page.id} className="mt-3">
          {onJump ? (
            <button
              type="button"
              onClick={() => onJump(page.id)}
              className="hover:text-foreground text-muted-foreground flex w-full items-center justify-between gap-3 text-left font-medium underline-offset-4 hover:underline"
            >
              <span>
                Step {order.indexOf(page.id) + 1} · {pageTitle(page)}
              </span>
              <ArrowRight className="size-4 shrink-0" />
            </button>
          ) : null}
          <ul className="text-muted-foreground mt-1 space-y-1">
            {theirs.map((issue, i) => (
              <li key={i}>
                {fieldLabel(schema, issueField(issue.path) ?? "") ?? "This form"}: {issue.message}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The issues on one page, keyed by question, for marking the controls. */
export function issuesByField(issues: SchemaIssue[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const issue of issues) {
    const fieldId = issueField(issue.path);
    // First one wins: two messages under one control is noise, and the first
    // is the one the server reported first.
    if (fieldId && !out.has(fieldId)) out.set(fieldId, issue.message);
  }
  return out;
}
