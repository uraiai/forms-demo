// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { OrganizationProfile } from "@clerk/react-router";
import { FormattedMessage } from "react-intl";

import { PageHeader } from "~/components/page-header";
import { intlFor } from "~/i18n";
import type { Route } from "./+types/team";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "team.meta" }) }];
}

/**
 * Members, invitations and roles come straight from Clerk. Clerk Organizations
 * are the source of truth for tenancy, so re-implementing member management
 * would mean maintaining a second, lesser copy of it -- this is the payoff for
 * that decision.
 *
 * Clerk enforces the permissions here: a `member` sees the roster read-only,
 * while an `admin` gets invite and role controls.
 */
export const handle = {
  header: () => <PageHeader title={<FormattedMessage id="team.title" />} />,
};

export default function Team(_: Route.ComponentProps) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 pt-2 sm:px-8 pb-10">
      <p className="text-sm text-muted-foreground">
        <FormattedMessage id="team.blurb" />
      </p>
      <div className="mt-6">
        <OrganizationProfile routing="hash" />
      </div>
    </main>
  );
}
