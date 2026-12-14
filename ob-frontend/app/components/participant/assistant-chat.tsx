// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useMemo } from "react";
import { UraiChat } from "@uraiai/chat-widget-react/ui";

import { PARTICIPANT_DISPLAY_COMPONENTS } from "~/components/chat-cards/participant";

/**
 * The chat inside the participant's assistant panel.
 *
 * Split from `assistant.tsx` so that file stays small enough to ship with the
 * page: everything the widget drags in lives behind this module's import.
 *
 * The agent on the other side is not the team's. It holds a token minted from
 * this person's own session, so the only thing it can read or write is this
 * submission -- and the endpoints that submit, sign out or touch files refuse
 * that token outright.
 */
export function AssistantChat({
  widgetToken,
  baseUrl,
  apiBaseUrl,
  userId,
  sessionToken,
  formTitle,
  editable,
  onAnswersChanged,
  onThreadOpened,
}: {
  widgetToken: string;
  baseUrl?: string;
  /** The ob-service host, passed to the agent as `meta.vars.baseUrl`. */
  apiBaseUrl?: string;
  /** Opaque, derived server-side. Never the submission id -- see the service. */
  userId: string;
  sessionToken: string;
  formTitle: string;
  editable: boolean;
  onAnswersChanged: () => void;
  /** A conversation is on screen -- new, restored or picked from the switcher. */
  onThreadOpened: (threadId: string) => void;
}) {
  /**
   * What the agent is allowed to say back to this page.
   *
   * Model-composed JSON, so it is untrusted: matched against a one-entry
   * allowlist, never dispatched dynamically, and never used to build a URL or
   * anything that reaches the DOM. The only authority it carries is "re-read
   * the form you are already looking at".
   */
  const handleCommand = useCallback(
    (command: unknown) => {
      const type =
        typeof command === "object" && command !== null && "type" in command
          ? (command as { type: unknown }).type
          : null;

      if (type === "answers.updated") {
        onAnswersChanged();
        return;
      }

      // A card, rendered by the widget from `displayComponents`. Nothing to do.
      if (
        typeof command === "object" &&
        command !== null &&
        (command as { command?: unknown }).command === "displayComponent"
      ) {
        return;
      }

      console.warn("[assistant] ignoring unrecognised command", command);
    },
    [onAnswersChanged],
  );

  /**
   * Context, never authority. `session_token` is what decides what the agent
   * may do and it is signed by ob-service; the rest is here so the agent need
   * not ask what it is looking at. A visitor can edit every one of these -- the
   * token included, which merely invalidates it -- and the worst that a tampered
   * `editable` can do is make the agent try a write the service then refuses.
   */
  const vars = useMemo(
    () => ({
      session_token: sessionToken,
      form_title: formTitle,
      editable,
      ...(apiBaseUrl ? { baseUrl: apiBaseUrl } : {}),
    }),
    [sessionToken, formTitle, editable, apiBaseUrl],
  );

  return (
    <UraiChat
      widgetToken={widgetToken}
      baseUrl={baseUrl}
      userId={userId}
      vars={vars}
      onCommand={handleCommand}
      // Every reason, not only `created`: a conversation started before the
      // page reported threads gets recorded when its owner next opens it.
      onThreadChange={(threadId) => {
        if (threadId) onThreadOpened(threadId);
      }}
      // They read the `/f` layout's data, which `onAnswersChanged` revalidates,
      // so a card is live without fetching.
      displayComponents={PARTICIPANT_DISPLAY_COMPONENTS}
      colorScheme="host"
      theme={THEME}
      labels={{
        placeholder: editable
          ? "Ask a question, or tell me an answer…"
          : "Ask about this form…",
        welcomeMessage: editable
          ? `Ask me anything about ${formTitle} — what a question means, what is left, or what happens next. Tell me your answers and I will fill them in for you to check, though you are the one who submits.`
          : `This form is no longer taking answers, but ask me anything about ${formTitle} and what you sent.`,
      }}
      // Two hooks for the stylesheet in `app.css`: the shared chat skin, and
      // the participant-only rules. See the comment there for why this is plain
      // CSS rather than `classNames`.
      className="ob-ask-chat ob-participant-chat h-full"
    />
  );
}

/**
 * The widget's design tokens, pointed at the app's own -- the same set the
 * team-side chat uses, and for the same reason: the chat lives in the light DOM
 * inside our tree, so `var(--primary)` resolves against the cascade every other
 * control on the page reads.
 */
export const THEME = {
  primaryColor: "var(--primary)",
  primaryTextColor: "var(--primary-foreground)",
  backgroundColor: "var(--background)",
  surfaceColor: "var(--card)",
  textColor: "var(--foreground)",
  mutedColor: "var(--muted-foreground)",
  borderColor: "var(--border)",
  userBubbleColor: "var(--primary)",
  userBubbleTextColor: "var(--primary-foreground)",
  assistantBubbleColor: "var(--muted)",
  assistantBubbleTextColor: "var(--foreground)",
  fontFamily: "inherit",
  radius: "var(--radius)",
  shadow: "none",
} as const;
