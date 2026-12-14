// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link, type UIMatch } from "react-router";
import { TriangleAlert } from "lucide-react";

import { BarList, Meter } from "~/components/submissions/bar-list";
import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";

import type { Analytics, FieldStats } from "~/lib/types";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";

import { intlFor } from "~/i18n";
import { FIELD_KIND } from "~/i18n/labels";
import type { Route } from "./+types/analytics";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage({ id: "analytics.meta" }, { title: loaderData.form.title })
        : intl.formatMessage({ id: "analytics.metaFallback" }),
    },
  ];
}

export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<Analytics>(args, `/api/forms/${args.params.formId}/analytics`);
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  return clientApiFetch<Analytics>(`/api/forms/${params.formId}/analytics`);
}
clientLoader.hydrate = false as const;

export const handle = {
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => {
    const base = `/app/forms/${match.params.formId}`;
    return (
      <PageHeader
        back={{ to: `${base}/responses`, labelId: "analytics.allResponses" }}
        title={<FormattedMessage id="analytics.title" />}
        subtitle={match.loaderData?.form.title}
      >
        <Button variant="outline" nativeButton={false} render={<Link to={`${base}/responses`} />}>
          <FormattedMessage id="analytics.responses" />
        </Button>
      </PageHeader>
    );
  },
};

export default function AnalyticsPage({ loaderData, params }: Route.ComponentProps) {
  const intl = useIntl();
  const { form, counts, funnel, fields } = loaderData;
  const base = `/app/forms/${params.formId}`;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 pt-2 sm:px-8 pb-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            <FormattedMessage id="analytics.funnelTitle" />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Every stage is a share of the people invited, so the four bars are
              directly comparable. Revoked invitations are out of all four — a
              revoked person who had already opened would otherwise push
              "opened" past "invited". */}
          <Meter label={intl.formatMessage({ id: "analytics.funnel.invited" })} value={funnel.invited} of={funnel.invited} />
          <Meter
            label={intl.formatMessage({ id: "analytics.funnel.opened" })}
            value={funnel.opened}
            of={funnel.invited}
            note={share(intl, funnel.opened, funnel.invited)}
          />
          <Meter
            label={intl.formatMessage({ id: "analytics.funnel.started" })}
            value={funnel.started}
            of={funnel.invited}
            note={share(intl, funnel.started, funnel.invited)}
          />
          <Meter
            label={intl.formatMessage({ id: "analytics.funnel.submitted" })}
            value={funnel.submitted}
            of={funnel.invited}
            note={share(intl, funnel.submitted, funnel.invited)}
          />
          {counts.in_progress > 0 ? (
            <p className="pt-1 text-xs text-muted-foreground">
              <FormattedMessage
                id="analytics.inProgress"
                values={{ count: counts.in_progress }}
              />
            </p>
          ) : null}
        </CardContent>
      </Card>

      {fields.length === 0 ? (
        <p className="mt-8 text-sm text-muted-foreground">
          <FormattedMessage id="analytics.publishFirst" />
        </p>
      ) : (
        <div className="mt-8 space-y-4">
          {fields.map((field) => (
            <Question key={field.field_id} field={field} submitted={counts.submitted} />
          ))}
        </div>
      )}
    </main>
  );
}

function Question({ field, submitted }: { field: FieldStats; submitted: number }) {
  const intl = useIntl();
  const { answered, reached } = field.drop_off;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {field.label}
          <Badge variant="secondary">
            {FIELD_KIND[field.field_type] ? (
              <FormattedMessage id={FIELD_KIND[field.field_type]!} />
            ) : (
              field.field_type
            )}
          </Badge>
          {!field.in_current_version ? (
            <Badge variant="outline">
              <FormattedMessage id="analytics.retired" />
            </Badge>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {field.diverged ? (
          <p className="flex items-start gap-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            {/* Aggregating across versions is the default; saying so where the
                question actually moved is what makes that default safe. */}
            <FormattedMessage id="analytics.diverged" />
          </p>
        ) : null}

        {field.distribution ? (
          <BarList bars={field.distribution} total={field.answered} />
        ) : null}

        {field.numeric ? (
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Stat label={intl.formatMessage({ id: "analytics.stat.median" })} value={round(intl, field.numeric.median)} />
            <Stat label={intl.formatMessage({ id: "analytics.stat.average" })} value={round(intl, field.numeric.avg)} />
            <Stat label={intl.formatMessage({ id: "analytics.stat.lowest" })} value={round(intl, field.numeric.min)} />
            <Stat label={intl.formatMessage({ id: "analytics.stat.highest" })} value={round(intl, field.numeric.max)} />
          </dl>
        ) : null}

        {field.date_range ? (
          <p className="text-sm">
            <FormattedMessage
              id="analytics.dateRange"
              values={{ min: field.date_range.min, max: field.date_range.max }}
            />
          </p>
        ) : null}

        <div className="space-y-3 border-t pt-4">
          <Meter
            label={intl.formatMessage({ id: "analytics.answeredOfSubmitted" })}
            value={field.answered}
            of={submitted}
            note={share(intl, field.answered, submitted)}
          />
          {/* Drafts count here and nowhere else: drop-off is the one question
              that is about the people who did not finish. */}
          <Meter
            label={intl.formatMessage({ id: "analytics.answeredOfReached" })}
            value={answered}
            of={reached}
            note={intl.formatMessage({ id: "analytics.ofReached" }, { reached })}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 tabular-nums">{value}</dd>
    </div>
  );
}

function share(intl: IntlShape, value: number, of: number): string {
  return of > 0
    ? intl.formatNumber(value / of, { style: "percent", maximumFractionDigits: 0 })
    : "—";
}

/** Two decimals at most: an average of 4.333333 reads as noise, not precision.
 *  Through `Intl` so the separator is the reader's -- French writes `4,33`. */
function round(intl: IntlShape, value: number): string {
  return intl.formatNumber(value, { maximumFractionDigits: 2 });
}
