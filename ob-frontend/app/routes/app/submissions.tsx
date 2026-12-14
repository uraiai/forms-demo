// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link, type UIMatch } from "react-router";
import { Inbox } from "lucide-react";

import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Card, CardContent } from "~/components/ui/card";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "~/components/ui/table";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import type { SubmissionsOverview } from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import { FORM_STATUS } from "~/i18n/labels";
import type { Route } from "./+types/submissions";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "submissions.meta" }) }];
}

/** Every form with what has come back for it, so this page answers "where are
 *  the responses" without a click per form. */
export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<SubmissionsOverview>(args, "/api/submissions");
}

export async function clientLoader(_: Route.ClientLoaderArgs) {
  return clientApiFetch<SubmissionsOverview>("/api/submissions");
}
clientLoader.hydrate = false as const;

export const handle = {
  // The count is context for the title rather than a line of its own, so it
  // rides beside it and drops away when the header runs out of room.
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => {
    const total = (match.loaderData?.forms ?? []).reduce((n, r) => n + r.submitted, 0);
    return (
      <PageHeader
        title={<FormattedMessage id="submissions.title" />}
        subtitle={
          total === 0 ? (
            <FormattedMessage id="submissions.empty" />
          ) : (
            <FormattedMessage id="submissions.total" values={{ count: total }} />
          )
        }
      />
    );
  },
};

export default function Submissions({ loaderData }: Route.ComponentProps) {
  const intl = useIntl();
  const rows = loaderData.forms;

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pt-2 sm:px-8 pb-10">
      {rows.length === 0 ? (
        <Card className="mt-6">
          <CardContent className="flex items-start gap-3 py-5 text-sm text-muted-foreground">
            <Inbox className="mt-0.5 size-4 shrink-0" />
            <span>
              <FormattedMessage id="submissions.noForms" />{" "}
              <FormattedMessage
                id="submissions.buildOne"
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
      ) : (
        <Table className="mt-6">
          <TableHeader>
            <TableRow>
              <TableHead>
                <FormattedMessage id="submissions.column.form" />
              </TableHead>
              <TableHead>
                <FormattedMessage id="submissions.column.status" />
              </TableHead>
              <TableHead className="text-right">
                <FormattedMessage id="submissions.column.submitted" />
              </TableHead>
              <TableHead className="text-right">
                <FormattedMessage id="submissions.column.inProgress" />
              </TableHead>
              <TableHead className="text-right">
                <FormattedMessage id="submissions.column.closes" />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ form, submitted, in_progress }) => (
              <TableRow key={form.id}>
                <TableCell>
                  <Link
                    to={
                      form.published_version_id
                        ? `/app/forms/${form.id}/responses`
                        : `/app/forms/${form.id}`
                    }
                    className="font-medium hover:underline"
                  >
                    {form.title}
                  </Link>
                </TableCell>
                <TableCell>
                  <Badge variant={form.status === "published" ? "default" : "secondary"}>
                    <FormattedMessage id={FORM_STATUS[form.status]} />
                  </Badge>
                </TableCell>
                <TableCell className="text-right tabular-nums">{submitted}</TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {in_progress}
                </TableCell>
                <TableCell className="text-right text-muted-foreground">
                  <span suppressHydrationWarning>
                    {form.closes_at
                      ? intl.formatDate(form.closes_at, { dateStyle: "medium" })
                      : intl.formatMessage({ id: "submissions.noClosingDate" })}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </main>
  );
}
