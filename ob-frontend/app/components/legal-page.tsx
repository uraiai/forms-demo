// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router";

import { Logo } from "~/components/landing/logo";

// Placeholder terms and privacy pages (see app/legal/). Replace the HTML files
// with your own before deploying this for anyone else. The markup is trusted,
// first-party HTML from this repo, so it is rendered as-is.
export function LegalPage({ html }: { html: string }) {
  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <header className="border-b">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <Logo className="size-7" />
            Forms Demo
          </Link>
          <nav className="flex gap-5 text-sm text-muted-foreground">
            <Link to="/privacy" className="hover:text-foreground">
              Privacy
            </Link>
            <Link to="/terms" className="hover:text-foreground">
              Terms
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1 px-4 py-12 sm:px-6">
        <article
          className={[
            "mx-auto max-w-3xl text-[15px] leading-relaxed text-foreground/90",
            "[&_h1]:mb-6 [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h1]:text-foreground",
            "[&_h2]:mt-10 [&_h2]:mb-4 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-foreground",
            "[&_p]:my-4 [&_strong]:font-semibold [&_strong]:text-foreground",
            "[&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-6 [&_li]:my-1.5",
            "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-sm",
          ].join(" ")}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </main>
    </div>
  );
}
