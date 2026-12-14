// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useState } from "react";
import { redirect } from "react-router";
import { getAuth } from "@clerk/react-router/server";
import { Eye } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";

import { FieldInput } from "~/components/participant/field-input";
import {
  PageNav,
  PageProgress,
  usePageHeading,
  usePager,
} from "~/components/participant/pager";
import { Button } from "~/components/ui/button";
import { Markdown } from "~/components/markdown";
import { intlFor } from "~/i18n";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import type {
  Answer,
  FormDetail,
  FormLogic,
  FormSchema,
  SchemaIssue,
} from "~/lib/types";
import type { Route } from "./+types/form";
import type { ParticipantThemeHandle } from "~/lib/participant-theme";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage(
            { id: "preview.meta" },
            { title: loaderData.form.title },
          )
        : intl.formatMessage({ id: "preview.metaFallback" }),
    },
  ];
}

/** The draft's palette: the preview is the participant's page, so it wears their colours. */
export const handle: ParticipantThemeHandle = {
  participantTheme: (data) =>
    (data as Route.ComponentProps["loaderData"] | undefined)?.form
      ?.participant_theme,
};

export async function loader(args: Route.LoaderArgs) {
  // This route sits outside the app layout, so it carries its own gate rather
  // than inheriting one.
  const { isAuthenticated } = await getAuth(args);
  if (!isAuthenticated) throw redirect("/sign-in");

  return serverApiFetch<FormDetail>(args, `/api/forms/${args.params.formId}`);
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  return clientApiFetch<FormDetail>(`/api/forms/${params.formId}`);
}
clientLoader.hydrate = false as const;

const EMPTY_SCHEMA: FormSchema = {
  schema_version: 1,
  pagination: "single",
  sections: [],
};

interface PreviewResult {
  logic: FormLogic;
  issues: SchemaIssue[];
  watched: string[];
}

/**
 * The form as a participant will meet it, for the person building it.
 *
 * Deliberately the **draft**, not the published version: the point is to try a
 * condition before committing it to everyone. Nothing is stored — there is no
 * submission, no invitation and no participant session here, so answers live
 * only in this tab and vanish when it closes.
 *
 * Conditions are still evaluated by the service, exactly as they are for a real
 * participant. Evaluating them here instead would mean a second implementation
 * that could disagree with the one that counts.
 */
export default function Preview({ loaderData }: Route.ComponentProps) {
  const intl = useIntl();
  const { form, draft, published_version } = loaderData;
  // The draft is what is being designed; fall back to what is live so preview
  // still works in the window between publishing and the next edit.
  const version = draft ?? published_version;

  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [result, setResult] = useState<PreviewResult>({
    logic: { hidden: [], hidden_sections: [], required: [], issues: [] },
    issues: [],
    watched: [],
  });

  const hidden = useMemo(
    () => new Set(result.logic.hidden),
    [result.logic.hidden],
  );
  const hiddenSections = useMemo(
    () => new Set(result.logic.hidden_sections),
    [result.logic.hidden_sections],
  );
  const alsoRequired = useMemo(
    () => new Set(result.logic.required),
    [result.logic.required],
  );
  const structural = useMemo(() => new Set(result.watched), [result.watched]);
  const [urgent, setUrgent] = useState(true);

  const setAnswer = useCallback(
    (fieldId: string, next: Answer | undefined) => {
      if (structural.has(fieldId)) setUrgent(true);
      setAnswers((current) => {
        const copy = { ...current };
        // Same rule as the participant page: clearing removes the key, because
        // a skip is an absence and `has()` has to be able to tell.
        if (next === undefined) delete copy[fieldId];
        else copy[fieldId] = next;
        return copy;
      });
    },
    [structural],
  );

  useEffect(() => {
    if (!version) return;
    const timer = setTimeout(
      async () => {
        try {
          setResult(
            await clientApiFetch<PreviewResult>(
              `/api/forms/${form.id}/preview`,
              {
                method: "POST",
                body: JSON.stringify({ answers }),
              },
            ),
          );
          setUrgent(false);
        } catch {
          // A preview that cannot reach the evaluator shows the form with nothing
          // hidden, which is the honest fallback: every question, none suppressed.
        }
      },
      urgent ? 0 : 400,
    );
    return () => clearTimeout(timer);
  }, [answers, form.id, version, urgent]);

  // An empty stand-in when there is nothing to preview yet: the pager is a
  // hook, so it cannot sit behind the early return below.
  const schema = version?.schema ?? EMPTY_SCHEMA;
  const pager = usePager(schema, hidden, hiddenSections);
  const headingRef = usePageHeading(pager.currentId);
  const stepping = schema.pagination === "paged" && pager.total > 1;

  if (!version) {
    return (
      <main className="mx-auto max-w-2xl p-6">
        <PreviewBanner />
        <p className="text-muted-foreground mt-6 text-sm">
          <FormattedMessage id="preview.nothingYet" />
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl p-6">
      <PreviewBanner />

      <header className="mt-6 mb-6">
        <h1 className="text-2xl font-semibold">
          {form.title || <FormattedMessage id="builder.untitledForm" />}
        </h1>
        {/* First page only, as the participant's page shows it. */}
        {form.description && pager.isFirst ? (
          <Markdown className="text-muted-foreground mt-1 text-sm">
            {form.description}
          </Markdown>
        ) : null}
      </header>

      {result.issues.length > 0 ? (
        <div className="border-destructive/50 bg-destructive/5 mb-6 rounded-md border p-4 text-sm">
          <p className="font-medium">
            <FormattedMessage id="preview.issues" />
          </p>
          <ul className="text-muted-foreground mt-2 space-y-1">
            {result.issues.map((issue, i) => (
              <li key={i}>{issue.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {stepping ? (
        <PageProgress index={pager.index} total={pager.total} />
      ) : null}

      <div className="space-y-8">
        {(pager.current?.sections ?? []).map((section, i) => (
          <section key={section.id} className="space-y-5">
            <div>
              <h2
                ref={i === 0 ? headingRef : undefined}
                tabIndex={i === 0 ? -1 : undefined}
                className="text-lg font-medium outline-none"
              >
                {section.title}
              </h2>
              {section.description ? (
                <Markdown className="text-muted-foreground text-sm">
                  {section.description}
                </Markdown>
              ) : null}
            </div>
            {section.fields
              .filter((f) => !hidden.has(f.id))
              .map((field) => (
                <FieldInput
                  key={field.id}
                  field={
                    alsoRequired.has(field.id)
                      ? { ...field, required: true }
                      : field
                  }
                  answer={answers[field.id]}
                  disabled={false}
                  // A preview has no submission, so a file question can be
                  // seen but not uploaded to -- there is nowhere to put bytes.
                  attachments={new Map()}
                  onChange={(next) => setAnswer(field.id, next)}
                  onAttachmentsChange={() => {}}
                />
              ))}
          </section>
        ))}
      </div>

      {stepping ? (
        <PageNav
          isFirst={pager.isFirst}
          isLast={pager.isLast}
          onBack={() => pager.goRelative(-1)}
          // No flush to wait for: the preview evaluates on its own debounce and
          // stores nothing, so a stale page corrects itself a moment later.
          onNext={() => pager.goRelative(1)}
        >
          {/* Nothing ends a preview, so the last page ends with nothing. */}
          <span />
        </PageNav>
      ) : null}

      <div className="mt-8 flex items-center gap-3 border-t pt-6">
        {/* No submit. There is nothing to submit to, and a button that looked
            live would be the one thing a preview must not fake. */}
        <Button
          variant="outline"
          onClick={() => {
            setAnswers({});
            setUrgent(true);
          }}
        >
          <FormattedMessage id="preview.reset" />
        </Button>
        <p className="text-muted-foreground text-xs">
          {intl.formatMessage(
            { id: "preview.answeredCount" },
            {
              count: Object.keys(answers).filter((id) => !hidden.has(id))
                .length,
            },
          )}
        </p>
      </div>
    </main>
  );
}

/** Says plainly that this is not the real thing, and never scrolls away. */
function PreviewBanner() {
  return (
    <div className="bg-muted text-muted-foreground flex items-center gap-2 rounded-md px-3 py-2 text-xs">
      <Eye className="size-3.5 shrink-0" />
      <FormattedMessage id="preview.banner" />
    </div>
  );
}
