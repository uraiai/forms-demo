// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared core of the API client. Deliberately free of any Clerk import so it can
 * be pulled into both the server and the browser bundle.
 *
 * The only difference between the two environments is where the base URL and the
 * token come from, and that lives in `api.server.ts` / `api.ts` respectively.
 */

export interface SchemaIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Present on a 422, listing what the server rejected and where. */
    readonly issues?: SchemaIssue[],
    /**
     * The decoded error body. Some conflicts carry data the caller needs to act
     * on rather than merely report -- `form_has_cards` says how much detaching
     * would destroy, `revision_conflict` says which revision won.
     */
    readonly details?: Record<string, unknown>,
  ) {
    super(`API request failed: ${status} ${code}`);
    this.name = "ApiError";
  }
}

export async function request<T>(
  baseUrl: string,
  path: string,
  token: string | null,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  // axum's `Json` extractor rejects a body with no Content-Type outright (415),
  // so this is set here rather than left to every call site to remember.
  // Only for a string body: a FormData upload must keep the multipart type the
  // browser generates, boundary and all.
  if (typeof init?.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });

  if (!response.ok) {
    // The service answers with `{ "error": "<code>" }`, plus `issues` on a 422.
    // Fall back to the status text for anything else (a proxy error page, say).
    const body = await response.json().catch(() => null);
    const code =
      typeof body === "object" && body !== null && "error" in body
        ? String((body as { error: unknown }).error)
        : response.statusText;
    const issues =
      typeof body === "object" && body !== null && "issues" in body &&
      Array.isArray((body as { issues: unknown }).issues)
        ? (body as { issues: SchemaIssue[] }).issues
        : undefined;

    throw new ApiError(
      response.status,
      code,
      issues,
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : undefined,
    );
  }

  // A 204 has no body, and `response.json()` on an empty one rejects with a
  // SyntaxError -- which every caller here would catch and report as a failed
  // request, for a request that succeeded. Deleting a tag and deleting a card
  // note both did exactly that: the row went, the toast said it had not, and
  // the list never revalidated.
  if (response.status === 204 || response.headers.get("Content-Length") === "0") {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}
