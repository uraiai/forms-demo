// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { getAuth } from "@clerk/react-router/server";
import type { LoaderFunctionArgs } from "react-router";

import { ApiError, request, type SchemaIssue } from "./api-core";

export { ApiError } from "./api-core";

/**
 * Server half of the API client, for `loader` / `action`.
 *
 * A server loader has no cookie jar, and the incoming `Cookie` header is only
 * as fresh as what the browser sent -- when Clerk refreshes the session during
 * this request the new value goes out on `Set-Cookie`, not back into the header
 * we would be forwarding. So rather than relay the cookie, we mint a fresh token
 * with `getToken()` and send it as a Bearer header. ob-service accepts either.
 */
export async function apiFetch<T>(
  args: LoaderFunctionArgs,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const { getToken } = await getAuth(args);
  const token = await getToken();

  // Server-to-server, so this needs an absolute URL; it addresses ob-service
  // directly rather than going back out through the proxy.
  const baseUrl = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8888";

  return request<T>(baseUrl, path, token, init);
}

/**
 * Participant-side server fetch.
 *
 * Unlike the Clerk path, this *does* forward the incoming cookie. The
 * participant session cookie is a stable, long-lived credential of our own --
 * there is no 60-second rotation and no handshake to bypass, so relaying it is
 * both safe and the only way a server loader can authenticate as the
 * participant.
 */
export async function participantFetch<T>(
  request: Request,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("Cookie", cookie);

  const baseUrl = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8888";
  return request_(baseUrl, path, headers, init);
}

/** Like `request` in api-core, but passes headers through verbatim. */
async function request_<T>(
  baseUrl: string,
  path: string,
  headers: Headers,
  init?: RequestInit,
): Promise<T> {
  headers.set("Accept", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });

  if (!response.ok) {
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
    throw new ApiError(response.status, code, issues);
  }

  return response.json() as Promise<T>;
}
