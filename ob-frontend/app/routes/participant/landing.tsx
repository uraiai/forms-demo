// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Form, redirect } from "react-router";

import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { participantFetch } from "~/lib/api.server";
import type { ParticipantLanding } from "~/lib/types";
import type { Route } from "./+types/landing";
import type { ParticipantThemeHandle } from "~/lib/participant-theme";

export function meta(_: Route.MetaArgs) {
  return [{ title: "Your form" }];
}

/** Drawn in the invited form's palette from the first page they see. */
export const handle: ParticipantThemeHandle = {
  participantTheme: (data) =>
    (data as Route.ComponentProps["loaderData"] | undefined)?.landing
      ?.participant_theme,
};

/**
 * A bare GET on a magic link must not change anything. Corporate mail scanners
 * (Defender, Proofpoint) prefetch URLs in email, so opening the link only
 * reads: it does not mark the invitation opened, and it does not consume the
 * token. The POST below is what exchanges it.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  try {
    const landing = await participantFetch<ParticipantLanding>(
      request,
      "/api/p/landing",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: params.token }),
      },
    );
    return { landing, token: params.token };
  } catch {
    // Unknown, revoked and expired all look identical from out here.
    return { landing: null, token: params.token };
  }
}

export async function action({ request, params }: Route.ActionArgs) {
  const upstream = await fetch(
    `${process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8888"}/api/p/exchange`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: params.token }),
    },
  );

  if (!upstream.ok) {
    return { error: "That link is no longer valid. Ask for a new one." };
  }

  // Relay the session cookie the service issued, then send them to the form.
  // The token never appears in a URL again after this redirect.
  const setCookie = upstream.headers.get("set-cookie");
  // 303, not the default 302: after a POST, only See Other unambiguously tells
  // every client to follow with GET. Browsers do that for 302 anyway, but
  // non-browser clients honour the spec and re-POST.
  return redirect("/f", {
    status: 303,
    headers: setCookie ? { "Set-Cookie": setCookie } : {},
  });
}

export default function Landing({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { landing } = loaderData;

  if (!landing) {
    return (
      <Shell title="This link is not valid">
        <p className="text-sm text-muted-foreground">
          It may have been replaced by a newer invitation, or withdrawn. Ask
          whoever invited you to send a fresh one.
        </p>
      </Shell>
    );
  }

  if (!landing.accepting) {
    return (
      <Shell title={landing.form_title}>
        <p className="text-sm text-muted-foreground">
          This form is not accepting responses at the moment.
        </p>
      </Shell>
    );
  }

  return (
    <Shell title={landing.form_title}>
      <p className="text-sm text-muted-foreground">
        {landing.already_submitted
          ? "You have already submitted this form. You can open it to review your answers."
          : "You can fill this in over several sittings — answers are saved as you go."}
      </p>
      {/* Naming the address before the exchange, so a forwarded link is
          obviously addressed to someone else. */}
      <p className="mt-4 text-sm">
        Continuing as <span className="font-medium">{landing.email}</span>
      </p>
      <Form method="post" className="mt-4">
        <Button type="submit">
          {landing.already_submitted ? "View my answers" : "Start"}
        </Button>
      </Form>
      {actionData?.error ? (
        <p className="mt-3 text-sm text-destructive">{actionData.error}</p>
      ) : null}
    </Shell>
  );
}

function Shell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg items-center p-6">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}
