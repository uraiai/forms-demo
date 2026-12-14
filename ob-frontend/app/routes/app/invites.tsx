// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import {
  Form as RouterForm, useFetcher, useNavigation, useRouteLoaderData, type UIMatch,
} from "react-router";
import { Copy, Mail } from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "~/components/ui/table";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { ApiError, apiFetch as serverApiFetch } from "~/lib/api.server";
import { cn } from "~/lib/utils";
import {
  PARTICIPANT_THEMES,
  type Form, type FormDetail, type Invitation, type InvitationList, type InviteResult,
  type ParticipantTheme,
} from "~/lib/types";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";

import { intlFor } from "~/i18n";
import { INVITATION_STATUS, INVITE_SKIP_REASON } from "~/i18n/labels";
import type { Route } from "./+types/invites";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "invites.meta" }) }];
}

export async function loader(args: Route.LoaderArgs) {
  const [form, list] = await Promise.all([
    serverApiFetch<FormDetail>(args, `/api/forms/${args.params.formId}`),
    serverApiFetch<InvitationList>(args, `/api/forms/${args.params.formId}/invitations`),
  ]);
  return { form: form.form, invitations: list.invitations };
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  const [form, list] = await Promise.all([
    clientApiFetch<FormDetail>(`/api/forms/${params.formId}`),
    clientApiFetch<InvitationList>(`/api/forms/${params.formId}/invitations`),
  ]);
  return { form: form.form, invitations: list.invitations };
}
clientLoader.hydrate = false as const;

export async function action(args: Route.ActionArgs) {
  const data = await args.request.formData();
  const intent = String(data.get("intent") ?? "invite");
  const base = `/api/forms/${args.params.formId}/invitations`;

  // One setting per submit, named by the checkbox that sent it, so the PATCH
  // carries only what changed.
  if (intent === "access") {
    const setting = String(data.get("setting"));
    if (setting !== "is_public" && setting !== "participant_assistant") {
      return { accessError: "invites.access.failed" as const };
    }
    try {
      await serverApiFetch(args, `/api/forms/${args.params.formId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [setting]: data.get("value") === "on" }),
      });
      return { accessOk: true as const };
    } catch (error) {
      return {
        accessError:
          error instanceof ApiError && error.status === 403
            ? ("invites.access.forbidden" as const)
            : ("invites.access.failed" as const),
      };
    }
  }

  // A palette, not an access setting: any member who can edit the form may
  // change it, so a refusal is only ever the generic failure.
  if (intent === "theme") {
    const theme = String(data.get("theme"));
    if (!(PARTICIPANT_THEMES as readonly string[]).includes(theme)) {
      return { themeError: "invites.access.failed" as const };
    }
    try {
      await serverApiFetch(args, `/api/forms/${args.params.formId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ participant_theme: theme }),
      });
      return { themeOk: true as const };
    } catch {
      return { themeError: "invites.access.failed" as const };
    }
  }

  if (intent === "resend" || intent === "revoke") {
    const id = String(data.get("invitationId"));
    try {
      await serverApiFetch(args, `${base}/${id}/${intent}`, { method: "POST" });
      return { ok: intent === "resend" ? ("invites.resent" as const) : ("invites.revoked" as const) };
    } catch {
      return {
        error:
          intent === "resend"
            ? ("invites.resendFailed" as const)
            : ("invites.revokeFailed" as const),
      };
    }
  }

  // One address per line or comma separated: pasting a list is the common case.
  const emails = String(data.get("emails") ?? "")
    .split(/[\n,;]+/)
    .map((e) => e.trim())
    .filter(Boolean);

  if (emails.length === 0) {
    return { error: "invites.needAnEmail" as const };
  }

  const result = await serverApiFetch<InviteResult>(args, base, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ emails }),
  });

  return { result };
}

export const handle = {
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => (
    <PageHeader
      back={{ to: `/app/forms/${match.params.formId}`, labelId: "invites.backToBuilder" }}
      title={<FormattedMessage id="invites.title" />}
      subtitle={match.loaderData?.form.title}
    />
  ),
};

export default function Invites({ loaderData, actionData, params }: Route.ComponentProps) {
  const intl = useIntl();
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";

  return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-2 sm:px-8 pb-10">
      <AccessCard form={loaderData.form} />
      <ThemeCard form={loaderData.form} />

      {loaderData.form.published_version_id === null ? (
        <Card className="mt-6">
          <CardContent className="py-5 text-sm text-muted-foreground">
            <FormattedMessage id="invites.publishFirst" />
          </CardContent>
        </Card>
      ) : (
        <RouterForm method="post" className="mt-6 space-y-3">
          <input type="hidden" name="intent" value="invite" />
          <Textarea
            name="emails"
            rows={3}
            placeholder={intl.formatMessage({ id: "invites.emailsPlaceholder" })}
            aria-label={intl.formatMessage({ id: "invites.emailsLabel" })}
          />
          <Button type="submit" disabled={busy}>
            <Mail className="size-4" />
            <FormattedMessage id={busy ? "invites.sending" : "invites.send"} />
          </Button>
        </RouterForm>
      )}

      {actionData && "error" in actionData && actionData.error ? (
        <p className="mt-3 text-sm text-destructive">
          <FormattedMessage id={actionData.error} />
        </p>
      ) : null}
      {actionData && "ok" in actionData && actionData.ok ? (
        <p className="mt-3 text-sm text-muted-foreground">
          <FormattedMessage id={actionData.ok} />
        </p>
      ) : null}
      {actionData && "result" in actionData && actionData.result ? (
        <div className="mt-3 space-y-1 text-sm">
          {actionData.result.sent.length > 0 ? (
            <p>
              <FormattedMessage
                id="invites.sentCount"
                values={{ count: actionData.result.sent.length }}
              />
            </p>
          ) : null}
          {actionData.result.skipped.map((s) => (
            <p key={s.email} className="text-muted-foreground">
              <FormattedMessage
                id="invites.skipped"
                values={{ email: s.email, reason: reason(intl, s.reason) }}
              />
            </p>
          ))}
        </div>
      ) : null}

      {loaderData.invitations.length > 0 ? (
        <Table className="mt-8">
          <TableHeader>
            <TableRow>
              <TableHead>Email</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Sent</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loaderData.invitations.map((invitation) => (
              <Row key={invitation.id} invitation={invitation} />
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="mt-8 text-sm text-muted-foreground">
          <FormattedMessage id="invites.empty" />
        </p>
      )}
    </main>
  );
}

function Row({ invitation }: { invitation: Invitation }) {
  const intl = useIntl();
  const fetcher = useFetcher();
  const revoked = invitation.status === "revoked";

  return (
    <TableRow>
      <TableCell>
        {invitation.email}
        {invitation.source === "self" ? (
          <Badge variant="outline" className="ms-2">
            <FormattedMessage id="invites.selfRegistered" />
          </Badge>
        ) : null}
      </TableCell>
      <TableCell>
        <Badge variant={badgeFor(invitation.status)}>
          <FormattedMessage id={INVITATION_STATUS[invitation.status]} />
        </Badge>
      </TableCell>
      <TableCell className="text-muted-foreground">
        {invitation.send_count}
        {invitation.last_sent_at ? (
          <span suppressHydrationWarning>
            <FormattedMessage
              id="invites.sentAt"
              values={{ date: intl.formatDate(invitation.last_sent_at, { dateStyle: "medium" }) }}
            />
          </span>
        ) : null}
      </TableCell>
      <TableCell className="text-right">
        {revoked || invitation.status === "submitted" ? null : (
          <fetcher.Form method="post" className="inline-flex gap-1">
            <input type="hidden" name="invitationId" value={invitation.id} />
            <Button type="submit" name="intent" value="resend" variant="ghost" size="sm">
              <FormattedMessage id="invites.resend" />
            </Button>
            <Button
              type="submit"
              name="intent"
              value="revoke"
              variant="ghost"
              size="sm"
              className="text-destructive"
            >
              <FormattedMessage id="invites.revoke" />
            </Button>
          </fetcher.Form>
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * The form's two access settings. Each checkbox saves the moment it changes,
 * through its own fetcher, and shows the value it asked for while that is in
 * flight -- a settings toggle that waits for the server before it moves reads
 * as broken.
 */
function AccessCard({ form }: { form: Form }) {
  const rootData = useRouteLoaderData("root") as
    | { participantAssistantConfigured?: boolean }
    | undefined;
  const assistantConfigured = Boolean(rootData?.participantAssistantConfigured);

  return (
    <Card className="mt-6">
      <CardContent className="space-y-5 py-5">
        <h2 className="text-sm font-medium">
          <FormattedMessage id="invites.access.heading" />
        </h2>

        <AccessToggle
          setting="is_public"
          saved={form.is_public}
          label="invites.access.public"
          hint="invites.access.publicHint"
        >
          {(on) =>
            on ? (
              form.published_version_id === null ? (
                <p className="text-sm text-muted-foreground">
                  <FormattedMessage id="invites.access.publicNeedsPublish" />
                </p>
              ) : (
                <JoinLink formId={form.id} />
              )
            ) : null
          }
        </AccessToggle>

        <AccessToggle
          setting="participant_assistant"
          saved={form.participant_assistant}
          label="invites.access.assistant"
          hint="invites.access.assistantHint"
        >
          {(on) =>
            on && !assistantConfigured ? (
              <p className="text-sm text-muted-foreground">
                <FormattedMessage id="invites.access.assistantUnavailable" />
              </p>
            ) : null
          }
        </AccessToggle>
      </CardContent>
    </Card>
  );
}

function AccessToggle({
  setting,
  saved,
  label,
  hint,
  children,
}: {
  setting: "is_public" | "participant_assistant";
  saved: boolean;
  label: "invites.access.public" | "invites.access.assistant";
  hint: "invites.access.publicHint" | "invites.access.assistantHint";
  children: (on: boolean) => React.ReactNode;
}) {
  const intl = useIntl();
  const fetcher = useFetcher<typeof action>();

  const pending = fetcher.formData?.get("setting") === setting;
  const on = pending ? fetcher.formData?.get("value") === "on" : saved;

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if ("accessError" in fetcher.data && fetcher.data.accessError) {
      toast.error(intl.formatMessage({ id: fetcher.data.accessError }));
    }
  }, [fetcher.state, fetcher.data, intl]);

  return (
    <div className="space-y-2">
      <label className="flex items-start gap-3 text-sm">
        <Checkbox
          className="mt-0.5"
          checked={on}
          onCheckedChange={(checked) =>
            fetcher.submit(
              { intent: "access", setting, value: checked === true ? "on" : "off" },
              { method: "post" },
            )
          }
        />
        <span>
          <span className="font-medium">
            <FormattedMessage id={label} />
          </span>
          <span className="mt-0.5 block text-muted-foreground">
            <FormattedMessage id={hint} />
          </span>
        </span>
      </label>
      <div className="ps-7">{children(on)}</div>
    </div>
  );
}

/**
 * The participant pages' palette. Every swatch is drawn *in* its theme -- the
 * `data-participant-theme` attribute on it makes `bg-primary` that theme's
 * primary -- so what is picked here is exactly what app.css will paint, with
 * no second list of colours to drift from it.
 */
function ThemeCard({ form }: { form: Form }) {
  const intl = useIntl();
  const fetcher = useFetcher<typeof action>();

  const pending = fetcher.formData?.get("intent") === "theme";
  const current = pending
    ? (String(fetcher.formData?.get("theme")) as ParticipantTheme)
    : form.participant_theme;

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if ("themeError" in fetcher.data && fetcher.data.themeError) {
      toast.error(intl.formatMessage({ id: fetcher.data.themeError }));
    }
  }, [fetcher.state, fetcher.data, intl]);

  return (
    <Card className="mt-6">
      <CardContent className="space-y-3 py-5">
        <div>
          <h2 id="participant-theme" className="text-sm font-medium">
            <FormattedMessage id="invites.theme.heading" />
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <FormattedMessage id="invites.theme.hint" />
          </p>
        </div>

        <div role="radiogroup" aria-labelledby="participant-theme" className="flex flex-wrap gap-2">
          {PARTICIPANT_THEMES.map((theme) => {
            const selected = theme === current;
            return (
              <label
                key={theme}
                data-participant-theme={theme}
                className={cn(
                  "relative flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm shadow-[var(--shadow-border)] transition-shadow",
                  "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                  selected
                    ? "bg-accent text-accent-foreground ring-2 ring-primary"
                    : "bg-card hover:shadow-[var(--shadow-border-hover)]",
                )}
              >
                <input
                  type="radio"
                  name="participant_theme"
                  value={theme}
                  checked={selected}
                  onChange={() =>
                    fetcher.submit({ intent: "theme", theme }, { method: "post" })
                  }
                  className="sr-only"
                />
                <span aria-hidden className="size-4 rounded-full bg-primary ring-2 ring-canvas" />
                <FormattedMessage id={`invites.theme.${theme}`} />
              </label>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function JoinLink({ formId }: { formId: string }) {
  const intl = useIntl();
  const path = `/f/join/${formId}`;
  // The origin only exists in the browser; the server renders the path, and
  // the full URL replaces it on hydration. Asking the request for its origin
  // would name the internal address behind the proxy.
  const [url, setUrl] = useState(path);
  useEffect(() => setUrl(`${window.location.origin}${path}`), [path]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(intl.formatMessage({ id: "invites.access.copied" }));
    } catch {
      // Clipboard access can be refused; the field is selectable either way.
    }
  }

  return (
    <div className="flex max-w-xl gap-2">
      <Input
        readOnly
        value={url}
        aria-label={intl.formatMessage({ id: "invites.access.publicLink" })}
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button type="button" variant="outline" onClick={copy}>
        <Copy className="size-4" />
        <FormattedMessage id="invites.access.copy" />
      </Button>
    </div>
  );
}

function badgeFor(status: Invitation["status"]) {
  if (status === "submitted") return "default" as const;
  if (status === "revoked") return "outline" as const;
  return "secondary" as const;
}

/** An unknown code is shown verbatim rather than swallowed — it is a signal. */
function reason(intl: IntlShape, code: string): string {
  const id = INVITE_SKIP_REASON[code];
  return id ? intl.formatMessage({ id }) : code;
}
