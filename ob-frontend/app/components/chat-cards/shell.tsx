// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router";
import { ArrowUpRight, MessageSquareText } from "lucide-react";
import { cn } from "cn";

import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";

/**
 * The frame every chat card shares.
 *
 * Small on purpose: a card sits in a conversation column that is narrow on the
 * Ask page and narrower in the panel beside a response, and it is read between
 * two replies rather than studied. So one title, one block of content, and a
 * footer of ways out -- into the app, or back into the conversation.
 */
export function CardFrame({
  title,
  aside,
  children,
  footer,
  className,
}: {
  title: React.ReactNode;
  /** A status badge or a count, beside the title. */
  aside?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <Card size="sm" className={cn("ob-chat-card my-2 w-full max-w-xl", className)}>
      <CardHeader className="flex items-start justify-between gap-3">
        <CardTitle className="min-w-0 truncate">{title}</CardTitle>
        {aside ? <div className="flex shrink-0 items-center gap-1.5">{aside}</div> : null}
      </CardHeader>
      {children ? <CardContent className="min-w-0">{children}</CardContent> : null}
      {footer ? <CardFooter className="flex flex-wrap gap-x-4 gap-y-1.5">{footer}</CardFooter> : null}
    </Card>
  );
}

/**
 * A way into the app. Always a path built in `contract.ts` from parsed ids --
 * this takes a string only because React Router's `Link` does.
 *
 * Same tab, deliberately: the back button returns to the conversation and the
 * thread switcher keeps it, so a card is a door rather than a detour.
 */
export function CardLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-0.5 text-xs font-medium text-foreground underline-offset-4 hover:underline"
    >
      {children}
      <ArrowUpRight className="size-3 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}

/**
 * A way further into the conversation: sends `text` as the person.
 *
 * `text` must come from the page's own catalogue, filled in with fetched data
 * -- never from props. A card that sent model-composed text would let a prompt
 * injection put words in somebody's mouth.
 */
export function CardReply({
  text,
  sendMessage,
  children,
}: {
  text: string;
  sendMessage: (text: string) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => sendMessage(text)}
      className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      <MessageSquareText className="size-3" aria-hidden="true" />
      {children}
    </button>
  );
}

export function CardLoading({ rows = 2 }: { rows?: number }) {
  return (
    <Card size="sm" className="ob-chat-card my-2 w-full max-w-xl" aria-busy="true">
      <CardHeader>
        <Skeleton className="h-4 w-1/2" />
      </CardHeader>
      <CardContent className="space-y-2">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-3 w-full" />
        ))}
      </CardContent>
    </Card>
  );
}

/**
 * A card that has nothing to show: its props did not parse, or what they named
 * is gone. Quiet and small -- it is usually an old card whose form was deleted,
 * and the reply above it still reads fine.
 */
export function CardUnavailable({ children }: { children: React.ReactNode }) {
  return (
    <p className="ob-chat-card my-2 w-full max-w-xl rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
      {children}
    </p>
  );
}
