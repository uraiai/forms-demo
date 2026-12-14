// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { createCookie } from "react-router";

import { DEFAULT_LOCALE, isLocale, negotiate, type Locale } from "./index";

/**
 * The rendered locale.
 *
 * A cookie rather than only a Clerk preference, because it is the one thing the
 * *server* loader and the browser can both see before hydration. Reading the
 * preference from Clerk would mean rendering the first paint in the wrong
 * language and swapping it after, which is exactly the flash this avoids.
 *
 * `httpOnly`: nothing in the browser needs to read this — the locale reaches
 * components through root loader data, not by parsing `document.cookie`.
 */
export const localeCookie = createCookie("locale", {
  path: "/",
  sameSite: "lax",
  httpOnly: true,
  maxAge: 60 * 60 * 24 * 365,
});

/**
 * Cookie, then the signed-in user's saved preference, then the browser, then
 * English.
 *
 * The cookie comes **first** on purpose. It is the choice made on this device,
 * and putting the Clerk preference ahead of it would fight the picker: Clerk's
 * session token is cached for about a minute, so for that minute it still
 * reports the old language and would keep undoing the change. The saved
 * preference is therefore only consulted where there is no cookie — a device
 * this user has not set a language on, which is exactly the case it exists for.
 *
 * `sessionLocale` reaches this from the Clerk session token, which only carries
 * it if the instance is configured to include the claim.
 * When it is not, this degrades to cookie → browser, and cross-device sync is
 * the only thing lost.
 */
export async function resolveLocale(
  request: Request,
  sessionLocale?: unknown,
): Promise<Locale> {
  const stored = await localeCookie.parse(request.headers.get("Cookie"));
  if (isLocale(stored)) return stored;
  if (isLocale(sessionLocale)) return sessionLocale;

  return negotiate(request.headers.get("Accept-Language")) ?? DEFAULT_LOCALE;
}
