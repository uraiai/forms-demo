// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Suspense, lazy } from "react";
import { useRouteLoaderData } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";
import { useAuth, useUser } from "@clerk/react-router";
import { MessageSquareText } from "lucide-react";

import type { AskContext, ResponseContext } from "~/components/ask/ask-chat";
import type { DocumentStatus, ResponseKnowledge } from "~/lib/types";

/**
 * ~400 kB of chat and markdown pipeline, behind its own boundary. The panel has
 * a screen of its own (`response-analyst.tsx`), so opening that screen is the
 * click that asks for it: most reviewers read the answers without asking
 * anything, and never fetch the chunk or mint a token.
 */
const AskChat = lazy(() =>
  import("~/components/ask/ask-chat").then((m) => ({ default: m.AskChat })),
);

/**
 * The chat beside one response, scoped to that response's documents.
 *
 * Same credential as `/app/ask`. What is different is that this chat is told
 * which response it is beside, and reads that response's documents through
 * `ob.search.response(submissionId, text)` -- an ob-service call that scopes to one
 * submission on the server.
 *
 * **It mounts no knowledge collection, deliberately.** A collection holds a
 * whole form, and Urai offers the three tools that reach one only when a
 * collection is in scope -- so declaring none removes `search_documents`,
 * `list_documents` and `read_document` from this conversation entirely.
 *
 * That is the fix for a measured failure, not caution. With the form's
 * collection mounted and the model told -- in its system prompt and again in a
 * per-request instruction carrying the literal folder id -- to pass a `path`,
 * it never once did across six runs on two models. It reached for
 * `list_documents {}` and then `read_document` on raw ids, and one answer named
 * a different applicant. Scoping that a model has to remember is not scoping.
 */
export function KnowledgePanel({
  knowledge,
  context,
  response,
  className,
}: {
  knowledge: ResponseKnowledge;
  context: AskContext;
  response: ResponseContext;
  className?: string;
}) {
  const intl = useIntl();
  const { user, isLoaded } = useUser();
  const { orgId } = useAuth();

  // Public, and served from the root loader: this route's `clientLoader` never
  // touches the server, so a client-side navigation here would otherwise
  // arrive without it.
  const rootData = useRouteLoaderData("root") as
    | {
        uraiWidgetToken?: string | null;
        uraiResponseWidgetToken?: string | null;
        uraiChatBaseUrl?: string | null;
        apiBaseUrl?: string | null;
      }
    | undefined;
  // The response analyst when it exists, Ask Forms when it does not. The two
  // agents take the same vars and the same signed session token, so falling
  // back changes which prompt answers and nothing else -- which is what makes
  // `URAI_RESPONSE_WIDGET_TOKEN` safe to roll out one deployment at a time.
  const widgetToken = rootData?.uraiResponseWidgetToken ?? rootData?.uraiWidgetToken;

  // Everything that is not searchable, which is the half a reviewer has to be
  // told about. A `ready` document needs no notice -- it does what the panel
  // already claims.
  const notices = knowledge.documents.filter((d) => d.status !== "ready");

  if (!widgetToken) {
    return (
      <aside className={className}>
        <Centered>{intl.formatMessage({ id: "responseChat.unconfigured" })}</Centered>
      </aside>
    );
  }

  return (
    <aside className={className}>
      <div className="flex h-full flex-col rounded-lg border bg-card">
        <header className="shrink-0 border-b px-4 py-3">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <MessageSquareText className="size-4 shrink-0" aria-hidden="true" />
            <FormattedMessage id="responseChat.title" />
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            <FormattedMessage id="responseChat.hint" />
          </p>
        </header>

        {notices.length > 0 ? (
          <div className="shrink-0 border-b px-4 py-3">
            <p className="text-xs font-medium text-muted-foreground">
              <FormattedMessage id="responseChat.docs.heading" />
            </p>
            <ul className="mt-1.5 space-y-1">
              {notices.map((doc) => (
                <li key={doc.attachment_id} className="text-xs text-muted-foreground">
                  <Notice doc={doc} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="min-h-0 flex-1">
          {!isLoaded || !user || !orgId ? (
            <Centered>{intl.formatMessage({ id: "ask.connecting" })}</Centered>
          ) : (
            <Suspense fallback={<Centered>{intl.formatMessage({ id: "ask.connecting" })}</Centered>}>
              <AskChat
                context={context}
                response={response}
                // No collections, on purpose -- see the note above. Passing
                // one here is what would hand this conversation the whole
                // form's documents and the tools to read them unscoped.
                widgetToken={widgetToken}
                baseUrl={rootData?.uraiChatBaseUrl ?? undefined}
                apiBaseUrl={rootData?.apiBaseUrl ?? undefined}
                // Suffixed rather than the bare Clerk user id, which is what
                // the Ask page uses. The widget files conversations under
                // `userId`, so without this every response's threads would
                // land in the same list as the Ask page's -- and a thread
                // started here would be resumable from there, still carrying
                // this participant's knowledge scope. Prefixed with the org for
                // the same reason the Ask page is. Still opaque, which is why
                // the Clerk ids were chosen to begin with.
                key={`${orgId}:${user.id}:sub:${response.submissionId}`}
                userId={`${orgId}:${user.id}:sub:${response.submissionId}`}
                // Nothing on this page renders a form document, and the agent
                // is not here to edit forms. A write it announces is still
                // worth a revalidate, which the route passes down.
                onFormChanged={() => {}}
              />
            </Suspense>
          )}
        </div>
      </div>
    </aside>
  );
}

/**
 * Why one document is not searchable.
 *
 * `skipped` says what Urai *can* read rather than only what it cannot, because
 * the person reading this is deciding whether to open the file themselves.
 */
function Notice({ doc }: { doc: DocumentStatus }) {
  const id =
    doc.status === "skipped"
      ? "responseChat.docs.skipped"
      : doc.status === "failed"
        ? "responseChat.docs.failed"
        : "responseChat.docs.pending";

  return <FormattedMessage id={id} values={{ filename: doc.filename }} />;
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 py-10 text-center">
      <p className="max-w-xs text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
