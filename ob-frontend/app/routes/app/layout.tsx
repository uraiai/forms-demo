// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { Outlet, redirect, useMatches, type UIMatch } from "react-router";
import { FormattedMessage } from "react-intl";
import { getAuth } from "@clerk/react-router/server";
import { CreateOrganization } from "@clerk/react-router";

import { AppSidebar } from "~/components/app-sidebar";
import { AppHeaderBar } from "~/components/page-header";
import { SidebarInset, SidebarProvider } from "~/components/ui/sidebar";
import { Toaster } from "~/components/ui/sonner";
import { apiFetch } from "~/lib/api.server";
import type { NavData } from "~/lib/types";
import type { Route } from "./+types/layout";

/**
 * Guard for the whole team-side app: a signed-in Clerk user with an active
 * organization. Everything below this route is org-scoped, and ob-service
 * rejects a token with no `o` claim, so there is nothing useful to render
 * without one.
 */
export async function loader(args: Route.LoaderArgs) {
  const { isAuthenticated, orgId } = await getAuth(args);

  if (!isAuthenticated) {
    throw redirect("/sign-in");
  }

  if (!orgId) {
    return { needsOrg: true, nav: null };
  }

  // What the sidebar lists. It rides on the layout's own loader rather than
  // fetching for itself, so it arrives with the first paint and re-reads on
  // every navigation -- which is what keeps "recent" honest after a form is
  // created, renamed or archived on the page beside it.
  //
  // Caught rather than thrown: a sidebar that cannot load its shortcuts is a
  // thinner sidebar, not a broken application. The page the member asked for
  // still renders, and the next navigation tries again.
  const nav = await apiFetch<NavData>(args, "/api/nav").catch(() => null);

  return { needsOrg: false, nav };
}

export default function AppLayout({ loaderData }: Route.ComponentProps) {
  if (loaderData.needsOrg) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-8">
        <div className="text-center">
          <h1 className="text-xl font-semibold">
            <FormattedMessage id="layout.createOrg.title" />
          </h1>
          <p className="text-muted-foreground">
            <FormattedMessage id="layout.createOrg.body" />
          </p>
        </div>
        <CreateOrganization afterCreateOrganizationUrl="/app" />
      </main>
    );
  }

  return (
    <SidebarProvider>
      <AppSidebar nav={loaderData.nav} />
      {/* `min-w-0` so a page wider than the viewport -- the responses table,
          which has one column per question -- scrolls inside itself rather than
          stretching the whole inset and pushing the page header off-screen.

          `bg-canvas` rather than the default white: cards are white, and a
          white card on a white page has nothing to stand on. */}
      <SidebarInset className="min-w-0 bg-canvas">
        <AppHeader />
        <Outlet />
        <Toaster />
      </SidebarInset>
    </SidebarProvider>
  );
}

/**
 * The one header the app has.
 *
 * It used to be 56px of chrome holding a single toggle, with a rule under it,
 * and then every page drew its own title 32px below that -- so the thing you
 * came to read started a third of the way down the viewport. A page now hands
 * its title and its actions up here through `handle.header`, and gets them back
 * on the same line as the toggle.
 *
 * Sticky and translucent rather than bordered: what separates it from the page
 * is the content sliding under the blur, which is a truer signal than a
 * hairline that is there whether you have scrolled or not. A page that exports
 * no header still gets the toggle, and looks the way it always did.
 */
function AppHeader() {
  const matches = useMatches();
  // `.reverse().find()` rather than `findLast`, which needs a newer lib target
  // than this project compiles against. Deepest match wins, so a nested route
  // can override its parent's header.
  const match = [...matches]
    .reverse()
    .find((m) => {
      const handle = m.handle as PageHandle | undefined;
      return handle?.header || handle?.ownHeader;
    });
  const handle = match?.handle as PageHandle | undefined;

  // The page draws the bar itself, because its header reads state this layout
  // cannot see. Rendering one here too would give it two.
  if (handle?.ownHeader) return null;

  return (
    <AppHeaderBar>{handle?.header && match ? handle.header(match) : null}</AppHeaderBar>
  );
}

type PageHandle = {
  header?: PageHeaderRenderer;
  /** The route renders its own `AppHeaderBar`. See `routes/app/builder.tsx`. */
  ownHeader?: boolean;
};

/**
 * The match is handed in so a header can read the route's params and loader
 * data -- which is all it gets, because it renders outside the page component
 * and so cannot reach the page's state.
 */
type PageHeaderRenderer = (match: UIMatch) => ReactNode;
