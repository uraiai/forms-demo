// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from "react";
import { Link } from "react-router";
import { useIntl } from "react-intl";
import { ArrowLeft } from "lucide-react";

import { Button } from "~/components/ui/button";
import { SidebarTrigger } from "~/components/ui/sidebar";
import type { MessageId } from "~/i18n/labels";

/**
 * The app header itself: one sticky, translucent bar with the sidebar toggle in
 * it, and whatever the page puts beside it.
 *
 * `routes/app/layout.tsx` renders this for every page. A route whose header
 * needs the page's own state -- the builder, whose title is an unsaved draft
 * name and whose status is a live save indicator -- sets `handle.ownHeader` so
 * the layout renders none, and uses this itself so there is still exactly one
 * bar and it still looks the same.
 */
export function AppHeaderBar({ children }: { children?: ReactNode }) {
  return (
    <header className="bg-canvas/80 sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 px-4 backdrop-blur-md">
      <SidebarTrigger className="-ms-1 shrink-0" />
      {children}
    </header>
  );
}

/**
 * What a page puts in the app header.
 *
 * A route exports `handle.header`, and `routes/app/layout.tsx` renders it on the
 * same line as the sidebar toggle. That is the whole of the arrangement: there
 * is one header in this app, and the page fills it in rather than drawing a
 * second one underneath.
 *
 * It follows that everything here has to come from the URL or the loader.
 * `handle` is rendered outside the page's own component, so a title that is
 * page state -- an unsaved form name, a save indicator -- has to stay in the
 * page, and that is why the builder and the board still draw their own.
 *
 * @see routes/app/forms.tsx for the simplest use, `analytics.tsx` for one that
 *      reads params and loader data off the match.
 */
export function PageHeader({
  back,
  title,
  subtitle,
  children,
}: {
  /**
   * Where this page sits under. Rendered as an icon, so `labelId` is what
   * names it for a screen reader -- a message id, because a `handle.header` is
   * a plain function and cannot reach `useIntl` itself.
   */
  back?: { to: string; labelId: MessageId };
  title: ReactNode;
  /** Context for the title -- a form's name, a count. Dropped on narrow screens. */
  subtitle?: ReactNode;
  /** Actions, pushed to the trailing edge. */
  children?: ReactNode;
}) {
  const intl = useIntl();

  return (
    <>
      {back ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: back.labelId })}
          nativeButton={false}
          render={<Link to={back.to} />}
        >
          <ArrowLeft className="size-4" strokeWidth={1.5} />
        </Button>
      ) : null}

      {/* `items-baseline` so the muted subtitle sits on the title's baseline
          rather than on the centre of a taller line box. */}
      <div className="flex min-w-0 items-baseline gap-2">
        <h1 className="font-heading truncate text-base font-semibold">{title}</h1>
        {subtitle ? (
          <span className="hidden truncate text-sm text-muted-foreground md:inline">
            {subtitle}
          </span>
        ) : null}
      </div>

      {children ? (
        <div className="ms-auto flex shrink-0 items-center gap-2">{children}</div>
      ) : null}
    </>
  );
}
