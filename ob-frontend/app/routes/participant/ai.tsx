// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Suspense, lazy, useCallback, useRef } from "react";
import { useRevalidator, useRouteLoaderData } from "react-router";

import { apiFetch } from "~/lib/api";
import { useAgentSession } from "~/lib/agent-session";
import { useParticipantForm } from "./layout";
import type { Route } from "./+types/ai";

/**
 * The chat, on its own chunk.
 *
 * ~400 kB of widget and markdown pipeline, which is why this is a route of its
 * own rather than a panel over the form: somebody who only ever fills the form
 * in never pays for it, and somebody who asks for help pays once, on the
 * navigation that asked. The participant page is the one page here that a
 * stranger opens on a phone, from an email.
 */
const AssistantChat = lazy(() =>
  import("~/components/participant/assistant-chat").then((m) => ({
    default: m.AssistantChat,
  })),
);

export function meta({ matches }: Route.MetaArgs) {
  const parent = matches.find(
    (match) => match?.id === "routes/participant/layout",
  );
  const title = (
    parent?.loaderData as { form?: { form_title?: string } } | undefined
  )?.form?.form_title;
  return [{ title: title ? `Assistant — ${title}` : "Assistant" }];
}

export default function ParticipantAi() {
  const { form_title, editable, assistant_enabled } = useParticipantForm();
  const revalidator = useRevalidator();
  // Not asked for at all on a form without one: the service would refuse it.
  const credential = useAgentSession(
    "/api/p/agent/session-token",
    assistant_enabled,
  );

  const rootData = useRouteLoaderData("root") as
    | {
        uraiParticipantWidgetToken?: string | null;
        uraiChatBaseUrl?: string | null;
        apiBaseUrl?: string | null;
      }
    | undefined;
  const widgetToken = rootData?.uraiParticipantWidgetToken;

  /**
   * The agent wrote answers. The form is not on screen -- it is the other
   * route -- so there is nothing to merge here; revalidating the session read
   * is what makes switching back to it show what was just written rather than
   * what was there when this page was opened.
   */
  const onAnswersChanged = useCallback(() => {
    revalidator.revalidate();
  }, [revalidator]);

  /**
   * Tells the service which conversation this is, so the team can read it
   * beside the answers. Once per thread per page: the service ignores repeats,
   * and the widget reports the same thread on every restore and switch.
   *
   * Best effort. A report that fails costs the team one transcript and the
   * participant nothing, so it is not retried and never shown -- and it is
   * forgotten, so the next time the thread opens it is sent again.
   */
  const reported = useRef(new Set<string>());
  const onThreadOpened = useCallback((threadId: string) => {
    if (reported.current.has(threadId)) return;
    reported.current.add(threadId);
    apiFetch("/api/p/assistant/threads", {
      method: "POST",
      body: JSON.stringify({ thread_id: threadId }),
    }).catch(() => {
      reported.current.delete(threadId);
    });
  }, []);

  // Reached by a bookmark or an old tab -- the header offers no way here.
  if (!assistant_enabled) {
    return (
      <Centered>
        This form does not offer an assistant. Fill the form in as usual — your
        answers save as you go.
      </Centered>
    );
  }

  if (!widgetToken) {
    return (
      <Centered>
        The assistant is not configured for this deployment. Fill the form in as
        usual — your answers save as you go.
      </Centered>
    );
  }

  if (credential === "failed") {
    return (
      <Centered>
        The assistant could not start just now. Your answers still save as you
        type — carry on without it.
      </Centered>
    );
  }

  // Held back until the credential exists rather than mounted with a null one:
  // a message sent in that window would reach the agent with nothing to
  // authenticate with, and it would fail in a way nobody can read.
  if (!credential) return <Centered>Starting…</Centered>;

  // This route always sends a chat id back. Refusing to mount without one is
  // not defensive noise: `userId` is what separates one person's conversations
  // from another's, and a wrong value there is the one mistake worth failing
  // closed over.
  if (!credential.chatUserId) {
    return <Centered>The assistant could not start just now.</Centered>;
  }

  return (
    <Suspense fallback={<Centered>Starting…</Centered>}>
      <AssistantChat
        widgetToken={widgetToken}
        baseUrl={rootData?.uraiChatBaseUrl ?? undefined}
        apiBaseUrl={rootData?.apiBaseUrl ?? undefined}
        userId={credential.chatUserId}
        sessionToken={credential.token}
        formTitle={form_title}
        editable={editable}
        onAnswersChanged={onAnswersChanged}
        onThreadOpened={onThreadOpened}
      />
    </Suspense>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <p className="max-w-sm text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
