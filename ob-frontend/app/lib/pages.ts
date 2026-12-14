// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Turning a form document into pages.
 *
 * A page is a **run of consecutive sections**: a section opens one unless it
 * says it continues the previous one. Pages are therefore derived, never
 * stored, and a single-page form is simply the one run that holds everything.
 *
 * This is structure, not evaluation. Nothing here interprets an expression --
 * it takes the hidden sets the server computed and groups what is left, so
 * there is still exactly one evaluator.
 */
import type { Answer, FormSchema, Section } from "./generated/schema";

export interface Page {
  /**
   * The id of the section that opens this page, whether or not that section
   * itself renders. Never an index: indices shift the moment a condition hides
   * a page, so a saved index names a different page after the next answer.
   */
  id: string;
  /** The sections on this page that the participant is actually shown. */
  sections: Section[];
}

/** True when this section has something to show: a question, or its own words. */
function renders(
  section: Section,
  hidden: Set<string>,
  hiddenSections: Set<string>,
): boolean {
  if (hiddenSections.has(section.id)) return false;
  // A section with no questions is a heading and a paragraph -- a disclaimer,
  // an interstitial. There is nothing to hide it but its own condition.
  if (section.fields.length === 0) return true;
  return section.fields.some((field) => !hidden.has(field.id));
}

/**
 * Every page in document order, including ones with nothing left to show.
 *
 * The empty ones are kept so navigation can step *past* a page a condition
 * emptied rather than losing its place; [`shownPages`] is what you render.
 */
export function pagesOf(
  schema: FormSchema,
  hidden: Set<string>,
  hiddenSections: Set<string>,
): Page[] {
  const pages: Page[] = [];
  const paged = schema.pagination === "paged";

  for (const [i, section] of schema.sections.entries()) {
    // The first section always opens page one, whatever it says about
    // continuing -- there is nothing before it to continue.
    if (i === 0 || (paged && !section.continues_page)) {
      pages.push({ id: section.id, sections: [] });
    }
    if (renders(section, hidden, hiddenSections)) {
      pages[pages.length - 1].sections.push(section);
    }
  }

  return pages;
}

export function shownPages(pages: Page[]): Page[] {
  return pages.filter((page) => page.sections.length > 0);
}

/**
 * Which page to actually display, given the one that was asked for.
 *
 * Falls *forward*: a page whose every section a condition has just hidden
 * hands the participant to the next one that renders rather than to an empty
 * screen or back to the start. An id from a different version, or from a page
 * that no longer exists, lands on the first page.
 */
export function resolvePage(pages: Page[], wanted: string | null | undefined): string | null {
  const shown = shownPages(pages);
  if (shown.length === 0) return null;
  if (!wanted) return shown[0].id;

  const at = pages.findIndex((page) => page.id === wanted);
  if (at === -1) return shown[0].id;

  const forward = pages.slice(at).find((page) => page.sections.length > 0);
  // Nothing left after it either -- everything below was conditional and is
  // gone -- so the last page that does render is the honest place to be.
  return (forward ?? shown[shown.length - 1]).id;
}

/** The page a question sits on, for turning a submit issue into a jump. */
export function pageOfField(pages: Page[], fieldId: string): Page | undefined {
  return pages.find((page) =>
    page.sections.some((section) => section.fields.some((f) => f.id === fieldId)),
  );
}

/**
 * The DOM id of a question on the form, which `/f?q=<fieldId>` jumps to.
 * Stable across versions because field ids are.
 */
export function questionDomId(fieldId: string): string {
  return `q-${fieldId}`;
}

/** The label a submit issue should carry, resolved from the whole document. */
export function fieldLabel(schema: FormSchema, fieldId: string): string | null {
  for (const section of schema.sections) {
    const field = section.fields.find((f) => f.id === fieldId);
    if (field) return field.label;
  }
  return null;
}

/** The `/fld_abc` an issue path carries, or null for one about the form. */
export function issueField(path: string): string | null {
  const id = path.replace(/^\//, "");
  return id.startsWith("fld_") ? id : null;
}

/**
 * Mirrors `Answer::is_blank` in ob-service, and is used for one thing only:
 * dropping a submit issue whose question has since been answered, so the
 * summary cannot go on demanding something already supplied.
 */
export function isBlank(answer: Answer | undefined): boolean {
  if (!answer) return true;
  const value = answer.value;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  // A false checkbox is an answer, not a blank -- as on the server.
  return false;
}

/** The title a page shows and a jump link names. */
export function pageTitle(page: Page): string {
  return page.sections[0]?.title ?? "";
}
