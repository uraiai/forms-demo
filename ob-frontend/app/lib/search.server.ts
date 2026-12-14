// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Server half of the search client, for `loader`.
 *
 * Separate from `search.ts` because `api.server.ts` imports Clerk's server SDK:
 * a shared module that reached it would drag that into the browser bundle, and
 * React Router's `dot-server` rule refuses the build outright -- which is how
 * this file came to exist.
 */

import type { LoaderFunctionArgs } from "react-router";

import { apiFetch as serverApiFetch } from "./api.server";
import type { SearchRequest, SearchResult } from "./types";

export function serverSearch(
  args: LoaderFunctionArgs,
  body: SearchRequest,
): Promise<SearchResult> {
  return serverApiFetch<SearchResult>(args, "/api/search", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
