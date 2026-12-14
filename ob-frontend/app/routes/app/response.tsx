// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link, type UIMatch } from "react-router";
import { Sparkles } from "lucide-react";

import { AnswerBlock } from "~/components/submissions/answer-view";
import { PageHeader } from "~/components/page-header";
import { ConversationPanel } from "~/components/submissions/conversation";
import { fileIndex } from "~/lib/files";
import { Timestamp } from "~/components/timestamp";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Separator } from "~/components/ui/separator";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import type { SubmissionDetail } from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import { SUBMISSION_STATUS } from "~/i18n/labels";
import type { Route } from "./+types/response";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage({ id: "response.meta" }, { email: loaderData.submission.email })
        : intl.formatMessage({ id: "response.metaFallback" }),
    },
  ];
}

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

/**
 * One person's answers, against the version of the form **they** were served.
 *
 * Not the newest version: the point of this page is to show what that person
 * was actually asked, which is why the questions come from their own pinned
 * version rather than from the merged column list the table uses.
 */
export const handle = {
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => (
    <PageHeader
      back={{
        to: `/app/forms/${match.params.formId}/responses`,
        labelId: "response.allResponses",
      }}
      title={match.loaderData?.submission.email}
      subtitle={match.loaderData?.form.title}
    >
      {/* `knowledge` is `null` when the deployment has no Urai key, which is
          "this deployment has no analyst" -- not "nothing indexed yet", which
          still gets a chat, just one with no documents to search. */}
      {match.loaderData?.knowledge ? (
        <Button variant="outline" nativeButton={false} render={
            <Link
              to={`/app/forms/${match.params.formId}/responses/${match.params.submissionId}/analyst`}
            />
          }>
          <Sparkles className="size-4" strokeWidth={1.5} aria-hidden="true" />
          <FormattedMessage id="response.askAnalyst" />
        </Button>
      ) : null}
    </PageHeader>
  ),
};

export default function Response({ loaderData, params }: Route.ComponentProps) {
  const intl = useIntl();
  const { form, submission, fields, assistant } = loaderData;
  // Only where there is something to say: a form that never offered the
  // assistant gets its answers the full width, but one that did says so even
  // when this person did not use it -- that is information too.
  const showConversation = assistant !== null || form.participant_assistant;
  const links = {
    files: fileIndex(loaderData.attachments),
    hrefFor: (id: string) =>
      `/api/forms/${params.formId}/submissions/${submission.id}/attachments/${id}`,
  };

  return (
    // Two columns where there is room for them, stacked where there is not.
    // The participant's conversation is beside the answers rather than under
    // them because it is read against them.
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 pt-2 sm:px-8 pb-10 xl:flex-row xl:items-start">
    <main className="min-w-0 max-w-3xl flex-1">
      {/* Status, version and whether the invitation still stands. The email and
          the form's name are in the app header; these are the details you read
          once you are here, so they stay with the answers. */}
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Badge variant={submission.status === "submitted" ? "default" : "secondary"}>
          <FormattedMessage id={SUBMISSION_STATUS[submission.status]} />
        </Badge>
        <span>
          <FormattedMessage id="response.versionLabel" values={{ version: submission.version }} />
        </span>
        {submission.invitation_status === "revoked" ? (
          <Badge variant="outline">
            <FormattedMessage id="response.invitationRevoked" />
          </Badge>
        ) : null}
      </p>

      <Card className="mt-6">
        <CardContent className="grid gap-4 py-5 text-sm sm:grid-cols-3">
          <Fact label={intl.formatMessage({ id: "response.fact.opened" })} iso={submission.first_opened_at} />
          <Fact label={intl.formatMessage({ id: "response.fact.lastSaved" })} iso={submission.last_saved_at} />
          <Fact label={intl.formatMessage({ id: "response.fact.submitted" })} iso={submission.submitted_at} />
        </CardContent>
      </Card>

      <p className="mt-8 text-sm text-muted-foreground">
        <FormattedMessage
          id={submission.status === "in_progress" ? "response.progressDraft" : "response.progress"}
          values={{ answered: submission.answered, questions: submission.questions }}
        />
      </p>

      <div className="mt-4 space-y-6">
        {fields.map((field, i) => (
          <div key={field.field_id}>
            {/* A rule where the section changes: the participant saw these as
                separate steps, so the answers keep that grouping. */}
            {i > 0 && field.section_position !== fields[i - 1].section_position ? (
              <Separator className="mb-6" />
            ) : null}
            <p className="text-sm font-medium">
              {field.label}
              {field.required ? <span className="text-destructive"> *</span> : null}
            </p>
            <div className="mt-1.5 text-sm">
              <AnswerBlock
                answer={submission.answers[field.field_id]}
                options={field.options}
                links={links}
              />
            </div>
          </div>
        ))}
      </div>
    </main>

      {showConversation ? (
        <ConversationPanel
          assistant={assistant}
          fields={fields}
          answers={submission.answers}
          // A real height, because the transcript inside fills what it is
          // given: on a wide screen it sticks and takes the viewport, and below
          // that it is a panel of its own under the answers.
          className="h-[32rem] w-full xl:sticky xl:top-8 xl:h-[calc(100svh-7rem)] xl:w-[26rem] xl:shrink-0"
        />
      ) : null}
    </div>
  );
}

function Fact({ label, iso }: { label: string; iso: string | null }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5">
        <Timestamp iso={iso} format="full" />
      </p>
    </div>
  );
}
