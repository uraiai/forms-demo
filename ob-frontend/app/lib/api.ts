// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { getToken } from "@clerk/react-router";

import { request } from "./api-core";

export { ApiError } from "./api-core";

/**
 * Browser half of the API client, for `clientLoader` / `clientAction`.
 *
 * No token plumbing: ob-service is on this origin, so the browser attaches
 * Clerk's `__session` cookie by itself and the backend reads it there.
 *
 * The one wrinkle is that `__session` holds a ~60s JWT which clerk-js refreshes
 * while the tab is alive. A tab returning from sleep can therefore present an
 * expired cookie, and because this is an XHR rather than a navigation, nothing
 * redirects -- we just get a 401. So on the first 401 we force a fresh token and
 * retry once, sending it explicitly as a Bearer header. That works whether or
 * not clerk-js has written the new value back to the cookie yet.
 */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await request<T>("", path, null, init);
  } catch (error) {
    if (!isUnauthorized(error)) {
      throw error;
    }

    const token = await getToken({ skipCache: true });
    if (!token) {
      throw error;
    }

    return request<T>("", path, token, init);
  }
}

function isUnauthorized(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status: unknown }).status === 401
  );
}
