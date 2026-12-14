// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Locale plumbing for the signed-in app.
 *
 * Scope is deliberate: `/app/*` only. The participant pages and the invitation
 * email are not translated, and neither is anything a member *authored* — a
 * question's label is their words, in their language, and stays that way.
 */
import { createIntl, createIntlCache, type IntlShape } from "react-intl";

import { en } from "./en";
import { fr } from "./fr";

export const LOCALES = ["en", "fr"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

/** What the picker in settings offers, in each language's own name. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  fr: "Français",
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function messagesFor(locale: Locale): Record<string, string> {
  return locale === "fr" ? fr : en;
}

/**
 * Best match for an `Accept-Language` header.
 *
 * Matches on the primary subtag, so `fr-CA` and `fr-BE` both get French rather
 * than falling back to English over a region we do not ship.
 */
export function negotiate(header: string | null): Locale {
  if (!header) return DEFAULT_LOCALE;

  const ranked = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params
        .map((p) => p.trim())
        .find((p) => p.startsWith("q="))
        ?.slice(2);
      return { tag: tag.trim().toLowerCase(), q: q === undefined ? 1 : Number(q) };
    })
    .filter((entry) => entry.tag !== "" && !Number.isNaN(entry.q))
    .sort((a, b) => b.q - a.q);

  for (const { tag } of ranked) {
    const primary = tag.split("-")[0];
    if (isLocale(primary)) return primary;
  }

  return DEFAULT_LOCALE;
}

/**
 * An `intl` outside React.
 *
 * `meta()` runs on both the server and the client but never inside the
 * component tree, so it cannot reach `IntlProvider` through a hook. Every
 * `meta` export takes its locale from root loader data — `matches[0].loaderData`
 * in React Router v8 — and builds one of these.
 *
 * The cache is module-scope and shared, which is what `createIntlCache` is for:
 * without it every call re-parses the ICU AST for the message it formats.
 */
const cache = createIntlCache();

export function intlFor(locale: Locale): IntlShape {
  return createIntl({ locale, messages: messagesFor(locale) }, cache);
}

/**
 * Makes a message id that is not in the catalogue a compile error, at every
 * `formatMessage` and `<FormattedMessage>` call site.
 *
 * With `fr` separately typed against `keyof typeof en`, this is the whole
 * safety story: `tsc` catches both a typo'd id and a French translation that
 * was never written.
 */
declare global {
  namespace FormatjsIntl {
    interface Message {
      ids: keyof typeof en;
    }
  }
}
