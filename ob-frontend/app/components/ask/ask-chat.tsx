// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UraiChat, type UraiChatHandle } from "@uraiai/chat-widget-react/ui";
import { useIntl } from "react-intl";

import { CardDataProvider } from "~/components/chat-cards/data";
import { TEAM_DISPLAY_COMPONENTS } from "~/components/chat-cards/team";
import { useAgentSession } from "~/lib/agent-session";

/** The form the conversation is pointed at, or null for the whole organization. */
export type AskContext = { formId: string; formTitle: string };

/**
 * One person's response, when the chat is the panel beside it.
 *
 * `submission_id` is the whole of it. The agent reads this response's documents
 * through `ob.search.response(submissionId, text)`, which scopes server-side; it does
 * not get a knowledge collection and therefore does not get `search_documents`,
 * `list_documents` or `read_document` at all.
 *
 * That is deliberate and was measured. Mounting the form's collection and
 * telling the model to pass a `path` did not hold: across six runs on two
 * models the path was never once passed, and an answer disclosed another
 * applicant by name.
 */
export type ResponseContext = { submissionId: string; email: string };

/**
 * Ask Forms: one chat with the agent, for the whole organization.
 *
 * The agent runs on Urai and reaches this service through `ob-urai-lib`, using
 * a token minted here. That token names an organization and a role -- never a
 * form -- so the agent can read and write anything its member could: every
 * form, the responses to them, the analytics, the boards. `context` is a
 * convenience on top of that, not a boundary: it tells the agent which form the
 * person is thinking about so they need not name it in every message.
 */
export function AskChat({
  context,
  response,
  collections,
  widgetToken,
  baseUrl,
  apiBaseUrl,
  userId,
  onFormChanged,
}: {
  context: AskContext | null;
  /** Set when this is the panel beside one response rather than the Ask page. */
  response?: ResponseContext;
  /**
   * Knowledge collection **ids** this conversation may search, on top of
   * whatever the agent itself has attached. Ids rather than slugs because the
   * widget token sits in the page source, so the unguessable id is what keeps
   * the rest of the organization's collections out of reach.
   */
  collections?: string[];
  widgetToken: string;
  /** Origin of the Urai chat service. Undefined uses its hosted default. */
  baseUrl?: string;
  /** The ob-service host, passed to the agent as `meta.vars.baseUrl`. */
  apiBaseUrl?: string;
  userId: string;
  onFormChanged: () => void;
}) {
  const intl = useIntl();
  const chat = useRef<UraiChatHandle>(null);
  const token = useAgentSession("/api/agent/session-token");
  // Moves when the agent says it wrote something, so every card in the thread
  // reads again -- see `CardDataProvider`.
  const [cardGeneration, setCardGeneration] = useState(0);

  /**
   * What the agent is allowed to say back to this page.
   *
   * The payload is JSON a model composed, so it is untrusted input: matched
   * against an allowlist, never dispatched dynamically, and never used to build
   * a URL or anything that reaches the DOM. The only authority it carries is
   * "re-read something you already have permission to read".
   */
  const handleCommand = useCallback(
    (command: unknown) => {
      const type =
        typeof command === "object" && command !== null && "type" in command
          ? (command as { type: unknown }).type
          : null;

      if (type === "form.updated") {
        setCardGeneration((n) => n + 1);
        onFormChanged();
        return;
      }

      // A card. The widget renders it from `displayComponents` by name, and
      // `onCommand` sees the raw payload as well; there is nothing to do here.
      if (isDisplayComponent(command)) return;

      // Deliberately silent for the user and loud for us: an unknown command is
      // a mismatch between this page and the agent's instructions, not
      // something a designer can act on.
      console.warn("[ask] ignoring unrecognised command", command);
    },
    [onFormChanged],
  );

  /**
   * Vars are read by the library on the other side. They are *context*, never
   * authority: `session_token` is what decides what the agent may do, and it is
   * signed by ob-service. `form_id` only says which form the person is looking
   * at -- the token still scopes every call to this organization, so the worst
   * a tampered value can do is point the agent at another of your own forms.
   *
   * Changing this object is enough: the widget diffs it and pushes the new vars
   * onto the live thread, so switching the picker mid-conversation does not
   * throw the conversation away.
   */
  const vars = useMemo(
    () =>
      token && token !== "failed"
        ? {
            session_token: token.token,
            ...(apiBaseUrl ? { baseUrl: apiBaseUrl } : {}),
            ...(context ? { form_id: context.formId, form_title: context.formTitle } : {}),
            ...(response
              ? {
                  submission_id: response.submissionId,
                  participant_email: response.email,
                }
              : {}),
          }
        : null,
    [token, apiBaseUrl, context, response],
  );

  // By identity, like `vars` and `theme`: a fresh array each render would push
  // the same scope onto the thread on every render.
  const scope = useMemo(() => collections ?? null, [collections]);

  /**
   * Re-declare the scope once the chat is up.
   *
   * The `collections` prop is applied when a thread is *created*. A thread the
   * widget resumes from its own session storage skips that path entirely, and
   * the prop is diffed against the value the widget was built with -- so a
   * resumed thread keeps whatever scope it was created with and never learns
   * about a new one.
   *
   * That is reachable here and silent when it happens: open this panel on a
   * response with nothing indexed yet, come back after the participant uploads,
   * and the conversation would search nothing while answering as if it had. One
   * idempotent call on mount closes it -- it patches a live thread and seeds the
   * next one, and re-sending the same ids is a no-op server-side.
   */
  const declareScope = useCallback(() => {
    if (!scope) return;
    chat.current?.setCollections(scope);
  }, [scope]);

  // Twice, because neither moment alone covers both cases: the effect seeds a
  // thread that does not exist yet, and `ready` is the first point at which a
  // resumed one does.
  useEffect(declareScope, [declareScope]);

  if (token === "failed") {
    return <Centered>{intl.formatMessage({ id: "ask.tokenFailed" })}</Centered>;
  }

  // Held back until the credential exists rather than mounted with a null one:
  // a message sent in that window would reach the agent with nothing to
  // authenticate with, and it would fail in a way the person cannot read.
  if (!vars) {
    return <Centered>{intl.formatMessage({ id: "ask.connecting" })}</Centered>;
  }

  return (
    <CardDataProvider generation={cardGeneration}>
      <UraiChat
        ref={chat}
        widgetToken={widgetToken}
        baseUrl={baseUrl}
        userId={userId}
        vars={vars}
        // Unioned with the agent's own collections, never narrowing them. The
        // agent has none attached, deliberately, so this is the whole of what its
        // knowledge search can reach.
        collections={scope}
        onReady={declareScope}
        onCommand={handleCommand}
        // Cards the agent can put in a reply: names only, props untrusted, and
        // every one of them fetches what it shows.
        displayComponents={TEAM_DISPLAY_COMPONENTS}
        // The widget inherits the app's light/dark by default, which is what we
        // want inside somebody's product; naming it keeps that from drifting.
        colorScheme="host"
        theme={THEME}
        labels={{
          placeholder: response
            ? intl.formatMessage({ id: "ask.placeholderResponse" }, { email: response.email })
            : context
              ? intl.formatMessage({ id: "ask.placeholderForm" }, { title: context.formTitle })
              : intl.formatMessage({ id: "ask.placeholder" }),
          welcomeMessage: response
            ? intl.formatMessage({ id: "ask.welcomeResponse" }, { email: response.email })
            : context
              ? intl.formatMessage({ id: "ask.welcomeForm" }, { title: context.formTitle })
              : intl.formatMessage({ id: "ask.welcome" }),
        }}
        // Scopes the stylesheet in `app.css` that makes this look native. See
        // the comment there for why this is plain CSS rather than `classNames`.
        className="ob-ask-chat h-full"
      />
    </CardDataProvider>
  );
}

function isDisplayComponent(command: unknown): boolean {
  return (
    typeof command === "object" &&
    command !== null &&
    (command as { command?: unknown }).command === "displayComponent"
  );
}

/**
 * The widget's design tokens, pointed at the app's own.
 *
 * These are emitted as CSS custom properties on the chat's root, and the chat
 * lives in the light DOM inside our tree -- so `var(--primary)` resolves
 * against the same cascade every other control here reads. That is worth more
 * than copying the values across: the widget's defaults are violet and this app
 * is deliberately achromatic, and anything hard-coded here would be a second
 * palette to keep in step. Derived shades are `color-mix(in oklab, …)` in the
 * widget's own stylesheet, which works on a `var()` like any other colour.
 *
 * Module-level because `theme` is a memo dependency by identity: an inline
 * object would rebuild the config on every render.
 */
const THEME = {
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
  // Inherit rather than name a family: the app loads Noto Sans as a variable font
  // and the chat should not go asking for a second one.
  fontFamily: "inherit",
  radius: "var(--radius)",
  shadow: "none",
} as const;

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-8 text-center">
      <p className="max-w-md text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
