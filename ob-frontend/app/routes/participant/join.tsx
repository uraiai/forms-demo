// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Form, useNavigation } from "react-router";

import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Markdown } from "~/components/markdown";
import { ApiError } from "~/lib/api";
import { participantFetch } from "~/lib/api.server";
import type { PublicJoin } from "~/lib/types";
import type { Route } from "./+types/join";
import type { ParticipantThemeHandle } from "~/lib/participant-theme";

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.join?.form_title ?? "Join" }];
}

/** The public form's palette, before anyone has an invitation. */
export const handle: ParticipantThemeHandle = {
  participantTheme: (data) =>
    (data as Route.ComponentProps["loaderData"] | undefined)?.join
      ?.participant_theme,
};

/**
 * A public form's join link.
 *
 * This page never opens the form. It asks for an address and the service
 * emails a link to it, so whoever fills the form in has proven they read that
 * inbox -- the same promise an invitation makes. From the emailed link on, it
 * *is* an invitation: `/f/:token`, the exchange, the cookie.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  try {
    const join = await participantFetch<PublicJoin>(
      request,
      `/api/p/join/${params.formId}`,
    );
    return { join };
  } catch (error) {
    // Not public, unpublished, archived and unknown all read the same.
    if (error instanceof ApiError && error.status === 404)
      return { join: null };
    throw error;
  }
}

export async function action({ request, params }: Route.ActionArgs) {
  const email = String((await request.formData()).get("email") ?? "").trim();
  if (!email) return { error: "Enter your email address." };

  try {
    await participantFetch(request, `/api/p/join/${params.formId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    return { sentTo: email };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 422)
        return { error: "That does not look like an email address." };
      if (error.status === 409)
        return { error: "This form is not accepting responses at the moment." };
      if (error.status === 404)
        return { error: "This form is no longer open for sign-ups." };
    }
    return {
      error: "We could not send your link just now. Try again in a moment.",
    };
  }
}

export default function Join({ loaderData, actionData }: Route.ComponentProps) {
  const { join } = loaderData;
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";

  if (!join) {
    return (
      <Shell title="This link is not open">
        <p className="text-sm text-muted-foreground">
          This form is not taking sign-ups. If you were expecting to fill it in,
          ask whoever shared the link.
        </p>
      </Shell>
    );
  }

  if (!join.accepting) {
    return (
      <Shell title={join.form_title}>
        <p className="text-sm text-muted-foreground">
          This form is not accepting responses at the moment.
        </p>
      </Shell>
    );
  }

  if (actionData && "sentTo" in actionData) {
    return (
      <Shell title="Check your email">
        {/* Worded the same whether a link went out or not: the service answers
            identically for an address that was already invited, or withdrawn,
            and this page must not undo that. */}
        <p className="text-sm text-muted-foreground">
          If{" "}
          <span className="font-medium text-foreground">
            {actionData.sentTo}
          </span>{" "}
          can take part, a link to{" "}
          <span className="font-medium text-foreground">{join.form_title}</span>{" "}
          is on its way. Open it to start — you can close the page and come back
          later with the same link.
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          Asked before? The newest email has the link that works.
        </p>
      </Shell>
    );
  }

  return (
    <Shell title={join.form_title}>
      {join.description ? (
        <Markdown className="text-sm text-muted-foreground">
          {join.description}
        </Markdown>
      ) : null}
      <Form method="post" className="mt-4 space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="email">Your email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            placeholder="you@example.com"
          />
          <p className="text-xs text-muted-foreground">
            We email you a personal link. Your answers save as you go, so you
            can finish over several sittings.
          </p>
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? "Sending…" : "Email me a link"}
        </Button>
        {actionData && "error" in actionData ? (
          <p className="text-sm text-destructive">{actionData.error}</p>
        ) : null}
      </Form>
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
