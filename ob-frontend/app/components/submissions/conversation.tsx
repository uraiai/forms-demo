// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Suspense, lazy, useState } from "react";
import { useRouteLoaderData } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";
import { MessageSquareText } from "lucide-react";

import { Timestamp } from "~/components/timestamp";
import type { Answer } from "~/lib/generated/schema";
import type { AskedField, SubmissionAssistant } from "~/lib/types";
import { cn } from "~/lib/utils";

/** The widget, on its own chunk -- see `conversation-viewer.tsx`. */
const ConversationViewer = lazy(() =>
  import("./conversation-viewer").then((m) => ({ default: m.ConversationViewer })),
);

/**
 * What the participant said to their assistant while filling the form in,
 * beside what they finally answered.
 *
 * Beside the answers rather than under them: it is part of the record of this
 * person, and read against it -- "they asked what counts as a dependant, then
 * answered two" only means something with the answer in view. The response
 * analyst, which used to be here, has a screen of its own.
 *
 * `assistant` is `null` when the participant never held a conversation; the
 * page renders this only when the form offers the assistant or one exists.
 */
export function ConversationPanel({
  assistant,
  fields,
  answers,
  className,
}: {
  assistant: SubmissionAssistant | null;
  fields: AskedField[];
  answers: Record<string, Answer>;
  className?: string;
}) {
  return (
    <aside className={className} aria-labelledby="conversation-heading">
      <div className="flex h-full flex-col rounded-lg border bg-card">
        <header className="shrink-0 border-b px-4 py-3">
          <h2 id="conversation-heading" className="flex items-center gap-2 text-sm font-medium">
            <MessageSquareText className="size-4 shrink-0" aria-hidden="true" />
            <FormattedMessage id="conversation.title" />
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            <FormattedMessage id="conversation.hint" />
          </p>
        </header>

        {assistant ? (
          <Threads assistant={assistant} fields={fields} answers={answers} />
        ) : (
          <div className="min-h-0 flex-1">
            <Centered>
              <FormattedMessage id="conversation.none" />
            </Centered>
          </div>
        )}
      </div>
    </aside>
  );
}

function Threads({
  assistant,
  fields,
  answers,
}: {
  assistant: SubmissionAssistant;
  fields: AskedField[];
  answers: Record<string, Answer>;
}) {
  const intl = useIntl();
  const { threads, chat_user_id } = assistant;
  // The newest first, since that is usually where they ended up.
  const [selected, setSelected] = useState(threads[threads.length - 1].thread_id);

  const rootData = useRouteLoaderData("root") as
    | { uraiParticipantWidgetToken?: string | null; uraiChatBaseUrl?: string | null }
    | undefined;
  const widgetToken = rootData?.uraiParticipantWidgetToken;

  return (
    <>
      {threads.length > 1 ? (
        <div className="shrink-0 border-b px-4 py-2">
          <div
            role="tablist"
            aria-label={intl.formatMessage({ id: "conversation.pick" })}
            className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-muted p-0.5"
          >
            {threads.map((thread, i) => {
              const active = thread.thread_id === selected;
              return (
                <button
                  key={thread.thread_id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelected(thread.thread_id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-md px-3 py-1 text-sm transition-[background-color,box-shadow,color] duration-150 ease-out",
                    active
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <FormattedMessage id="conversation.nth" values={{ n: i + 1 }} />
                  <span className="text-xs text-muted-foreground">
                    <Timestamp iso={thread.created_at} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        {widgetToken ? (
          <Suspense fallback={<Centered>{intl.formatMessage({ id: "conversation.loading" })}</Centered>}>
            <ConversationViewer
              widgetToken={widgetToken}
              baseUrl={rootData?.uraiChatBaseUrl ?? undefined}
              chatUserId={chat_user_id}
              threadId={selected}
              fields={fields}
              answers={answers}
            />
          </Suspense>
        ) : (
          // The deployment lost its participant widget after the conversation
          // happened. The thread is still in Urai; this page has no
          // way to open it.
          <Centered>{intl.formatMessage({ id: "conversation.unconfigured" })}</Centered>
        )}
      </div>
    </>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 py-10 text-center">
      <p className="max-w-xs text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
