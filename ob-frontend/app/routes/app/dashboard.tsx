// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router";
import { CalendarClock, FileText, Inbox } from "lucide-react";

import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Timestamp } from "~/components/timestamp";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import type { Dashboard } from "~/lib/types";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";

import { intlFor } from "~/i18n";
import type { Route } from "./+types/dashboard";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "dashboard.meta" }) }];
}

export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<Dashboard>(args, "/api/dashboard");
}

export async function clientLoader(_: Route.ClientLoaderArgs) {
  return clientApiFetch<Dashboard>("/api/dashboard");
}
clientLoader.hydrate = false as const;

export const handle = {
  header: () => <PageHeader title={<FormattedMessage id="dashboard.title" />} />,
};

export default function DashboardPage({ loaderData }: Route.ComponentProps) {
  const intl = useIntl();
  const { counts, upcoming_deadlines, recent_submissions, submissions_enabled } = loaderData;

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pt-2 sm:px-8 pb-10">

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={intl.formatMessage({ id: "dashboard.stat.forms" })} value={counts.total} />
        <Stat label={intl.formatMessage({ id: "dashboard.stat.published" })} value={counts.published} />
        <Stat label={intl.formatMessage({ id: "dashboard.stat.drafts" })} value={counts.drafts} />
        <Stat label={intl.formatMessage({ id: "dashboard.stat.closingThisWeek" })} value={counts.closing_soon} />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarClock className="size-4" /> <FormattedMessage id="dashboard.deadlines.title" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {upcoming_deadlines.length === 0 ? (
              <Empty>
                <FormattedMessage id="dashboard.deadlines.empty" />
              </Empty>
            ) : (
              <ul className="space-y-3">
                {upcoming_deadlines.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-4">
                    <Link to={`/app/forms/${d.id}`} className="truncate hover:underline">
                      {d.title}
                    </Link>
                    <span className="shrink-0 text-sm text-muted-foreground">
                      {formatDeadline(intl, d.closes_at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Inbox className="size-4" /> <FormattedMessage id="dashboard.latest.title" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {!submissions_enabled ? (
              <Empty>
                <FormattedMessage id="dashboard.latest.notCollecting" />
              </Empty>
            ) : recent_submissions.length === 0 ? (
              <Empty>
                <FormattedMessage id="dashboard.latest.empty" />
              </Empty>
            ) : (
              <ul className="space-y-3">
                {recent_submissions.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-4">
                    <Link
                      to={`/app/forms/${s.form_id}/responses/${s.id}`}
                      className="min-w-0 truncate hover:underline"
                    >
                      <span>{s.email}</span>
                      <span className="text-muted-foreground"> · {s.form_title}</span>
                    </Link>
                    <span className="shrink-0 text-sm text-muted-foreground">
                      <Timestamp iso={s.submitted_at} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {counts.total === 0 ? (
        <Card className="mt-6">
          <CardContent className="flex items-center gap-3 py-6 text-sm text-muted-foreground">
            <FileText className="size-4" />
            <span>
              <FormattedMessage
                id="dashboard.empty"
                values={{
                  a: (chunks) => (
                    <Link to="/app/forms" className="underline">
                      {chunks}
                    </Link>
                  ),
                }}
              />
            </span>
          </CardContent>
        </Card>
      ) : null}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <CardContent className="py-5">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function formatDeadline(intl: IntlShape, iso: string): string {
  const closes = new Date(iso);
  const days = Math.ceil((closes.getTime() - Date.now()) / 86_400_000);
  const date = intl.formatDate(closes, { month: "short", day: "numeric" });

  // `plural` rather than `days === 1`: French says `0 jour` and `1 jour`, both
  // singular. The `<= 0` branch hides that here, but the rule is the rule.
  return days <= 0
    ? intl.formatMessage({ id: "dashboard.deadline.today" }, { date })
    : intl.formatMessage({ id: "dashboard.deadline.inDays" }, { date, days });
}
