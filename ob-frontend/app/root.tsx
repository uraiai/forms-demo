// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteLoaderData,
} from "react-router";
import { ClerkProvider } from "@clerk/react-router";
import { clerkMiddleware, rootAuthLoader } from "@clerk/react-router/server";
import { IntlProvider } from "react-intl";

import { DEFAULT_LOCALE, messagesFor, type Locale } from "~/i18n";
import { resolveLocale } from "~/i18n/locale.server";
import { useParticipantTheme } from "~/lib/participant-theme";
import type { ParticipantTheme } from "~/lib/types";
import type { Route } from "./+types/root";
import "./app.css";

/** Taken from the prop itself; `@clerk/types` is not hoisted under pnpm. */
type ClerkLocalization = React.ComponentProps<typeof ClerkProvider>["localization"];

// `rootAuthLoader` throws at runtime without this, and React Router v8 has
// middleware on by default (v7 needed the v8_middleware future flag).
export const middleware: Route.MiddlewareFunction[] = [clerkMiddleware()];

/**
 * The callback form, not `{ ...(await rootAuthLoader(args)), locale }`.
 *
 * Without a callback `rootAuthLoader` is typed `Promise<LoaderFunctionReturn>` —
 * a union that includes `Response` — so spreading it is a compile error. The
 * callback overload is typed `Promise<ReturnType<Callback>>`, and
 * `rootAuthLoader` merges Clerk's own state in for us.
 */
export async function loader(args: Route.LoaderArgs) {
  return rootAuthLoader(args, async ({ request }) => {
    // `.data` stripped first. React Router's single fetch asks for a
    // navigation's loader data at `/f.data`, not `/f`, so a naive pathname test
    // passes on the document request and fails on every client-side navigation
    // after it -- which is the whole participant flow, since the landing page
    // navigates to the form rather than reloading.
    const path = new URL(request.url).pathname.replace(/\.data$/, "");
    // Two different audiences, three widgets, and neither audience has any
    // business seeing the other's. The tokens are public by design, so this
    // is tidiness rather than a control -- but a participant page that ships
    // the team widget's token invites exactly the confusion this app spends
    // the rest of its auth code avoiding.
    const team = path.startsWith("/app");
    const participant = path === "/f" || path.startsWith("/f/");

    return {
      // Only the signed-in app is translated. Everything else — the participant
      // pages, sign-in, the marketing route — is English, so it must say so:
      // `<html lang="fr">` over English copy misleads a screen reader and breaks
      // hyphenation. `request.auth` is Clerk's, which is how the saved preference
      // is read server-side rather than reconciled in the browser after paint.
      locale: team
        ? await resolveLocale(request, request.auth?.sessionClaims?.locale)
        : DEFAULT_LOCALE,
      // The chat widget's public token. It identifies the widget and
      // authenticates nobody -- it sits in the page for anyone to read, which is
      // why the agent's authority comes from a separate signed token instead.
      // Served from the root so it survives a client-side navigation into a
      // route whose own `clientLoader` never reaches the server.
      uraiWidgetToken: team ? (process.env.URAI_WIDGET_TOKEN ?? null) : null,
      // The response analyst's widget, for the panel beside one response. A
      // different agent from Ask Forms -- same audience and same authority, but
      // its own prompt and, deliberately, no knowledge tools at all. Unset
      // falls back to `uraiWidgetToken` at the panel, so a deployment that has
      // not made the agent yet keeps the chat it already had.
      uraiResponseWidgetToken: team
        ? (process.env.URAI_RESPONSE_WIDGET_TOKEN ?? null)
        : null,
      // The participant assistant is a different widget with a different agent
      // behind it, because it holds a different credential.
      //
      // The team side gets it too, for one thing only: the response page shows
      // a participant's conversations read-only, and a thread can only be read
      // through the widget it was held on. Nothing on the team side mounts it
      // with a composer.
      uraiParticipantWidgetToken:
        participant || team ? (process.env.URAI_PARTICIPANT_WIDGET_TOKEN ?? null) : null,
      // Whether that assistant exists at all, for the team-side switch that
      // turns it on per form.
      participantAssistantConfigured: team
        ? Boolean(process.env.URAI_PARTICIPANT_WIDGET_TOKEN)
        : false,
      // Unset means the widget's own default, the hosted deployment. Set it to
      // develop against a local urai-chat.
      uraiChatBaseUrl: process.env.URAI_CHAT_BASE_URL ?? null,
      // The ob-service host the agent's library calls, sent as the widget var
      // `baseUrl`. Deployed, API_INTERNAL_URL is the public origin, which is
      // what Urai can reach. A visitor can edit the var, so the agent's network allowlist is
      // what bounds where a tampered value can send the session token.
      apiBaseUrl:
        team || participant ? (process.env.API_INTERNAL_URL ?? null) : null,
    };
  });
}

/**
 * The document now varies by cookie and by the browser's language, so any cache
 * in front of it must not serve one visitor's language to another.
 */
export const headers: Route.HeadersFunction = () => ({
  Vary: "Cookie, Accept-Language",
});


/**
 * The rendered locale, for the places that sit outside `IntlProvider`.
 *
 * `useRouteLoaderData` rather than `useLoaderData`: `Layout` also wraps the
 * `ErrorBoundary`, and when root's own loader is what threw there is no loader
 * data at all — hence the fallback rather than an assertion.
 */
function useRootLocale(): Locale {
  const data = useRouteLoaderData<typeof loader>("root");
  return data?.locale ?? DEFAULT_LOCALE;
}

export function Layout({ children }: { children: React.ReactNode }) {
  const locale = useRootLocale();
  // Participant pages only; `null` everywhere in the team app.
  const participantTheme = useParticipantTheme();

  // React owns <html> after hydration and patches the attribute on navigation,
  // but this costs nothing and survives a regression in that behaviour.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return (
    <html lang={locale} data-participant-theme={participantTheme ?? undefined}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <FaviconLinks theme={participantTheme} />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

/**
 * The landing page's logo as the favicon, recoloured to the participant theme
 * on participant pages so the tab says whose page it is as well.
 *
 * Rendered here rather than from a `links` export: root's `links` cannot see
 * which route matched, and a route's own `links` would *add* a second pair
 * beside root's, leaving the browser to pick one.
 *
 * The SVG is what current browsers use; the `.ico` (16, 32 and 48 px, rendered
 * from the same SVG) is for the ones that do not take an SVG icon.
 * `sizes="32x32"` on it is deliberate: a browser that can use both then prefers
 * the SVG, which `sizes="any"` would not guarantee.
 */
function FaviconLinks({ theme }: { theme: ParticipantTheme | null }) {
  const name = theme ? `favicon-${theme}` : "favicon";
  return (
    <>
      <link rel="icon" href={`/${name}.ico`} sizes="32x32" />
      <link rel="icon" href={`/${name}.svg`} type="image/svg+xml" />
    </>
  );
}

/**
 * Clerk's own widgets are localized through its `localization` prop, not our
 * catalogue — `OrganizationSwitcher`, `UserButton`, `OrganizationProfile` and
 * `CreateOrganization` all render Clerk's strings.
 *
 * Loaded dynamically and only for French. The French resource is ~83 KB, and a
 * static import would put it in the entry chunk for every participant filling
 * in a form — a population this slice deliberately does not translate. English
 * passes `undefined`, which is already Clerk's built-in default, so there is
 * nothing to fetch in the common case.
 */
function useClerkLocalization(locale: Locale): ClerkLocalization {
  const [resource, setResource] = useState<ClerkLocalization>();

  useEffect(() => {
    if (locale !== "fr") {
      setResource(undefined);
      return;
    }
    let live = true;
    import("@clerk/localizations/fr-FR").then((m) => {
      if (live) setResource(m.frFR);
    });
    return () => {
      live = false;
    };
  }, [locale]);

  return resource;
}

export default function App({ loaderData }: Route.ComponentProps) {
  const locale = loaderData.locale;
  const clerkLocalization = useClerkLocalization(locale);

  return (
    <ClerkProvider
      loaderData={loaderData}
      localization={clerkLocalization}
      signInFallbackRedirectUrl="/app"
      signUpFallbackRedirectUrl="/app"
      afterSignOutUrl="/"
    >
      <IntlProvider locale={locale} defaultLocale={DEFAULT_LOCALE} messages={messagesFor(locale)}>
        <Outlet />
      </IntlProvider>
    </ClerkProvider>
  );
}

/**
 * Deliberately untranslated. `ErrorBoundary` renders outside `IntlProvider`, so
 * it has no `intl` to reach; giving it one would mean a second provider on the
 * path that runs when everything else has already failed.
 */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "Oops!";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Error";
    details =
      error.status === 404
        ? "The requested page could not be found."
        : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="pt-16 p-4 container mx-auto">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && (
        <pre className="w-full p-4 overflow-x-auto">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
