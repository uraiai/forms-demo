// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { NavLink, Outlet, useRouteLoaderData } from "react-router";
import { FileText, Sparkles } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { ApiError } from "~/lib/api";
import { participantFetch } from "~/lib/api.server";
import { cn } from "~/lib/utils";
import type { ParticipantForm } from "~/lib/types";
import type { Route } from "./+types/layout";
import type { ParticipantThemeHandle } from "~/lib/participant-theme";

/** The form's palette, once the session names a form. */
export const handle: ParticipantThemeHandle = {
  participantTheme: (data) =>
    (data as Route.ComponentProps["loaderData"] | undefined)?.form
      ?.participant_theme,
};

/**
 * The shell both participant views share: the form, and the assistant.
 *
 * They are two routes rather than two states of one, because they are two very
 * different pages -- one is a long document you scroll and type into, the other
 * is a chat that drags ~400 kB of markdown pipeline behind it. Routing between
 * them means the browser loads each one when it is asked for, and the back
 * button does what it looks like it does.
 *
 * This route owns the session read, so the header can name the form on both
 * views and there is one place that knows what "your link has expired" looks
 * like.
 */
export async function loader({ request }: Route.LoaderArgs) {
  // Server-side, so the participant's own cookie is forwarded; unlike Clerk
  // there is no rotating token to go stale.
  try {
    return {
      form: await participantFetch<ParticipantForm>(request, "/api/p/form"),
    };
  } catch (error) {
    // No cookie, expired, revoked, or signed out. All look the same from here,
    // and none of them is a server error -- the person needs a fresh link.
    if (error instanceof ApiError && error.status === 401) {
      return { form: null };
    }
    throw error;
  }
}

/**
 * Re-read on every move between the two views.
 *
 * React Router would otherwise keep a parent's data across a child navigation,
 * and the assistant writes answers on the other route -- so coming back to the
 * form would show what it looked like before you asked for help. One cheap
 * request per switch is the right price for that.
 */
export function shouldRevalidate() {
  return true;
}

/** Read by both children, so the session is fetched once per view. */
export function useParticipantForm(): ParticipantForm {
  const data = useRouteLoaderData<typeof loader>("routes/participant/layout");
  // Both children render below the guard in this file, so by the time one of
  // them asks, there is a session.
  return data!.form!;
}

export default function ParticipantLayout({
  loaderData,
}: Route.ComponentProps) {
  const rootData = useRouteLoaderData("root") as
    { uraiParticipantWidgetToken?: string | null } | undefined;
  // No assistant configured for this deployment, or turned off for this form,
  // means no tab for it: an invitation to a page that can only apologise is
  // worse than no invitation.
  const hasAssistant =
    Boolean(rootData?.uraiParticipantWidgetToken) &&
    Boolean(loaderData.form?.assistant_enabled);

  if (!loaderData.form) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg items-center p-6">
        <Card className="w-full">
          <CardHeader>
            <CardTitle>You need a fresh link</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            This session has ended, or the link that started it was replaced.
            Open the most recent invitation email to carry on.
          </CardContent>
        </Card>
      </main>
    );
  }

  const { form_title, email } = loaderData.form;

  return (
    // One viewport, owned here: the chat sizes itself against what is left
    // below the header, and the form scrolls inside the same box. Without a
    // height at this level the chat's composer ends up below the fold.
    <div className="flex h-svh flex-col">
      <header className="shrink-0 border-b">
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 py-3">
          {/* The page's heading lives here rather than in either view, so it
              stays put when you switch between them -- and so there is exactly
              one of it. */}
          <div className="min-w-0">
            <h1 className="truncate font-medium">{form_title}</h1>
            <p className="truncate text-xs text-muted-foreground">{email}</p>
          </div>

          {hasAssistant ? (
            <nav
              aria-label="Views"
              className="inline-flex rounded-lg border bg-muted/40 p-0.5"
            >
              <ModeLink
                to="/f"
                end
                icon={<FileText className="size-4" />}
                label="Form"
              />
              <ModeLink
                to="/f/ai"
                icon={<Sparkles className="size-4" />}
                label="Ask AI"
              />
            </nav>
          ) : null}
        </div>
      </header>

      {/* `min-h-0` so a child that wants the remaining height gets exactly
          that, and one that scrolls scrolls inside it rather than growing the
          page past the viewport. */}
      <div className="min-h-0 flex-1">
        <Outlet />
      </div>
    </div>
  );
}

/**
 * One of the two views. A `NavLink`, so which one you are on is a fact about
 * the URL rather than a piece of state this component has to keep -- and so it
 * is still true after a reload.
 */
function ModeLink({
  to,
  end,
  icon,
  label,
}: {
  to: string;
  end?: boolean;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      // `end` on the form only, or /f would light up while /f/ai is open.
      className={({ isActive }) =>
        cn(
          "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
          isActive
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground",
        )
      }
    >
      {icon}
      {label}
    </NavLink>
  );
}
