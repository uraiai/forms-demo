// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { UIMatch } from "react-router";
import { FormattedMessage } from "react-intl";

import { PageHeader } from "~/components/page-header";
import { KnowledgePanel } from "~/components/submissions/knowledge-panel";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import type { SubmissionDetail } from "~/lib/types";

import { intlFor } from "~/i18n";
import type { Route } from "./+types/response-analyst";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage({ id: "responseAnalyst.meta" }, { email: loaderData.submission.email })
        : intl.formatMessage({ id: "responseAnalyst.metaFallback" }),
    },
  ];
}

// The same read as the response page. The chat needs only the form, the email
// and the knowledge status, but one endpoint that answers both pages is one
// endpoint that decides who may see this response.
export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<SubmissionDetail>(
    args,
    `/api/forms/${args.params.formId}/submissions/${args.params.submissionId}`,
  );
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  return clientApiFetch<SubmissionDetail>(
    `/api/forms/${params.formId}/submissions/${params.submissionId}`,
  );
}
clientLoader.hydrate = false as const;

export const handle = {
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => (
    <PageHeader
      back={{
        to: `/app/forms/${match.params.formId}/responses/${match.params.submissionId}`,
        labelId: "responseAnalyst.back",
      }}
      title={match.loaderData?.submission.email}
      subtitle={match.loaderData?.form.title}
    />
  ),
};

/**
 * The response analyst, on a screen of its own.
 *
 * It used to be a panel beside the answers, which is where the participant's
 * own conversation now sits: that one is part of the record, read in the same
 * pass as the answers, and this one is a tool somebody opens on purpose. The
 * chat gets the whole width it is given, and the response page stays a page
 * for reading.
 */
export default function ResponseAnalyst({ loaderData }: Route.ComponentProps) {
  const { form, submission, knowledge } = loaderData;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col px-4 pt-2 pb-6 sm:px-8">
      {knowledge ? (
        <KnowledgePanel
          knowledge={knowledge}
          context={{ formId: form.id, formTitle: form.title }}
          response={{ submissionId: submission.id, email: submission.email }}
          // The viewport less the app header and this page's padding, so the
          // composer stays on screen and the transcript scrolls inside.
          className="h-[calc(100svh-6rem)]"
        />
      ) : (
        // No Urai key in this deployment. The response page does not link here
        // then, so this is a bookmark or a hand-typed URL.
        <p className="py-16 text-center text-sm text-muted-foreground">
          <FormattedMessage id="responseChat.unconfigured" />
        </p>
      )}
    </div>
  );
}
