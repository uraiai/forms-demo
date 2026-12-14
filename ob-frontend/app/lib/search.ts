// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * The one place the browser calls `POST /api/search`.
 *
 * Three surfaces reach this endpoint -- the search page, the responses table
 * and the board -- and they differ only by which scope they name. Keeping the
 * call here means the floor on query length, the "no query is not a search"
 * rule, and the shape of the body are decided once.
 *
 * Split the way `api.ts` and `api.server.ts` are, and for the same reason: the
 * server half imports Clerk's server SDK, and a shared module that reaches it
 * pulls the whole thing into the browser bundle. Everything here is safe in
 * either environment; `serverSearch` lives in `search.server.ts`.
 */

import { apiFetch as clientApiFetch } from "./api";
import type { ResponseMatch, SearchRequest, SearchResult } from "./types";

/**
 * `routes::search::MIN_QUERY`. Shorter than this is a 400, so a search box that
 * fires on every keystroke has to know the floor rather than discover it.
 */
export const MIN_QUERY = 2;

/** Whether a typed term is long enough to send. Trims, as the service does. */
export function searchable(query: string | null | undefined): query is string {
  return (query ?? "").trim().length >= MIN_QUERY;
}

export function clientSearch(body: SearchRequest): Promise<SearchResult> {
  return clientApiFetch<SearchResult>("/api/search", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * The responses half keyed by submission, which is what the two *filtering*
 * surfaces want.
 *
 * A search returns one row per document, and one response can contribute
 * several -- their answers and two uploads are three rows about one person. The
 * responses table and the board both draw one row or one card per person, so
 * they group here rather than each inventing the same reduction.
 */
export function bySubmission(matches: ResponseMatch[]): Map<string, ResponseMatch[]> {
  const index = new Map<string, ResponseMatch[]>();
  for (const match of matches) {
    const existing = index.get(match.submission_id);
    if (existing) existing.push(match);
    else index.set(match.submission_id, [match]);
  }
  return index;
}
