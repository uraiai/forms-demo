// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { ComponentType, ReactNode } from "react";
import { Link } from "react-router";
import { Show } from "@clerk/react-router";
import { ArrowRight, FileSearch, KeyRound, MessagesSquare } from "lucide-react";

import { Logo } from "~/components/landing/logo";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/home";

// Placeholder landing page for the demo. Replace the copy with your own.

export function meta(_: Route.MetaArgs) {
  return [
    { title: "Forms Demo" },
    {
      name: "description",
      content: "An example forms application built on the Urai platform.",
    },
  ];
}

type Icon = ComponentType<{ className?: string }>;

const FEATURES: { icon: Icon; title: string; body: string }[] = [
  {
    icon: MessagesSquare,
    title: "Chat widget",
    body: "Assistants for the team and for participants, embedded with the Urai chat SDK and its custom display components.",
  },
  {
    icon: FileSearch,
    title: "Knowledge search",
    body: "Answers and uploaded files pushed to the Urai Knowledge API and searched with citations.",
  },
  {
    icon: KeyRound,
    title: "Widget authentication",
    body: "Short-lived, signed session tokens that let an agent act for the signed-in user without exposing a secret to the browser.",
  },
];

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <SiteHeader />

      <main className="flex-1">
        <section className="mx-auto max-w-4xl px-4 pt-16 text-center sm:px-6 sm:pt-24">
          <h1 className="text-4xl font-light tracking-tight text-balance sm:text-6xl">
            Forms Demo
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-pretty text-muted-foreground">
            An example application that shows how to build on the Urai
            platform. Build forms, invite participants by email and review
            their responses, with an AI assistant on both sides.
          </p>
          <CallToAction className="mt-9 justify-center" />
        </section>

        <section className="px-4 py-20 sm:px-6 sm:py-24">
          <div className="mx-auto grid max-w-5xl gap-4 md:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <article
                key={title}
                className="rounded-2xl bg-card p-6 shadow-[var(--shadow-border)]"
              >
                <span className="grid size-11 place-items-center rounded-xl bg-secondary text-primary [&_svg]:size-5">
                  <Icon />
                </span>
                <h2 className="mt-5 text-lg font-semibold">{title}</h2>
                <p className="mt-2 text-sm leading-relaxed text-pretty text-muted-foreground">
                  {body}
                </p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-8 text-sm text-muted-foreground sm:px-6">
        <span className="flex items-center gap-2">
          <Logo className="size-5" />
          Forms Demo
        </span>
        <nav className="flex items-center gap-5">
          <Link to="/privacy" className="hover:text-foreground">
            Privacy
          </Link>
          <Link to="/terms" className="hover:text-foreground">
            Terms
          </Link>
          <Link to="/sign-in" className="hover:text-foreground">
            Sign in
          </Link>
        </nav>
      </footer>
    </div>
  );
}

function SiteHeader() {
  return (
    <header className="sticky top-0 z-20 bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
        <Link to="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <Logo className="size-7" />
          Forms Demo
        </Link>
        <nav className="flex items-center gap-2">
          <Show
            when="signed-in"
            fallback={
              <Button variant="ghost" nativeButton={false} render={<Link to="/sign-in" />}>
                Sign in
              </Button>
            }
          >
            <PillLink to="/app">Open app</PillLink>
          </Show>
        </nav>
      </div>
    </header>
  );
}

function CallToAction({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-wrap gap-3", className)}>
      <Show
        when="signed-in"
        fallback={
          <>
            <PillLink to="/sign-up">
              Get started <ArrowRight data-icon="inline-end" />
            </PillLink>
            <PillLink to="/sign-in" variant="outline">
              Sign in
            </PillLink>
          </>
        }
      >
        <PillLink to="/app">
          Go to your forms <ArrowRight data-icon="inline-end" />
        </PillLink>
      </Show>
    </div>
  );
}

function PillLink({
  to,
  variant = "primary",
  children,
}: {
  to: string;
  variant?: "primary" | "outline";
  children: ReactNode;
}) {
  return (
    <Button
      nativeButton={false}
      render={<Link to={to} />}
      variant={variant === "outline" ? "outline" : "default"}
      className={cn("h-11 rounded-full px-6 text-[15px]", variant === "outline" && "bg-white")}
    >
      {children}
    </Button>
  );
}
