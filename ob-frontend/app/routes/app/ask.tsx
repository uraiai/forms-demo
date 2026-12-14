// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Suspense, lazy, useCallback, useMemo } from "react";
import { useRevalidator, useRouteLoaderData, useSearchParams, type UIMatch } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";
import { useAuth, useUser } from "@clerk/react-router";

import type { AskContext } from "~/components/ask/ask-chat";
import { PageHeader } from "~/components/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import type { FormList } from "~/lib/types";

import { intlFor } from "~/i18n";
import type { Route } from "./+types/ask";

/**
 * The chat SDK and its markdown pipeline are ~400 kB, so it stays out of the
 * server render and arrives as its own chunk once this route is on screen.
 * `lazy` never resolves during SSR, which is also what keeps a widget that
 * expects a browser out of the server bundle.
 */
const AskChat = lazy(() =>
  import("~/components/ask/ask-chat").then((m) => ({ default: m.AskChat })),
);

/** No form chosen. A uuid can never collide with it. */
const ALL = "all";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "ask.meta" }) }];
}

// The list is here for the context picker, and for one other reason: it is the
// allowlist that turns `?form=<id>` -- which anyone can type -- into a form this
// organization actually has.
export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<FormList>(args, "/api/forms");
}

export async function clientLoader(_: Route.ClientLoaderArgs) {
  return clientApiFetch<FormList>("/api/forms");
}
clientLoader.hydrate = false as const;

/**
 * The picker is the page's only header control and it is driven entirely by the
 * URL, so it lifts into the app header without lifting any state with it. The
 * subtitle that used to sit under the title is gone: the chat opens with a
 * welcome message that says the same thing in more room.
 */
export const handle = {
  // `loaderData` is optional on a match: a deeper loader can throw and leave
  // this one rendering an error boundary, and the header still renders.
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => (
    <AskHeader forms={match.loaderData?.forms ?? []} />
  ),
};

function AskHeader({ forms }: { forms: FormList["forms"] }) {
  const intl = useIntl();
  const [searchParams, setSearchParams] = useSearchParams();
  const selected = forms.find((form) => form.id === searchParams.get("form")) ?? null;

  const itemLabels: Record<string, string> = useMemo(
    () => ({
      [ALL]: intl.formatMessage({ id: "ask.context.all" }),
      ...Object.fromEntries(forms.map((form) => [form.id, form.title])),
    }),
    [forms, intl],
  );

  return (
    <PageHeader title={<FormattedMessage id="ask.title" />}>
      {/* A span rather than a <label>: the trigger is a button, which a
          label cannot legally name -- the accessible name comes from
          `aria-label` on the trigger itself. */}
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span aria-hidden="true">
          <FormattedMessage id="ask.context.label" />
        </span>
        <Select
          value={selected?.id ?? ALL}
          onValueChange={(value) =>
            setSearchParams(value === ALL ? {} : { form: String(value) }, {
              // A change of subject is not a place in history, and the
              // transcript must not scroll because the header changed.
              replace: true,
              preventScrollReset: true,
            })
          }
        >
          <SelectTrigger
            className="max-w-64"
            aria-label={intl.formatMessage({ id: "ask.context.label" })}
          >
            {/* Rendered from `itemLabels` rather than left to the part's own
                lookup, which reads the label off a mounted item and so shows
                a raw id until the popup has been opened once. `min-w-0` and
                the inner span are what let a long title end in an ellipsis:
                a flex item will not shrink below its content without it. */}
            <SelectValue className="min-w-0">
              {(value: unknown) => (
                <span className="truncate">{itemLabels[String(value)] ?? itemLabels[ALL]}</span>
              )}
            </SelectValue>
          </SelectTrigger>
          {/* Sized to the longest title rather than to the trigger: the
              trigger is deliberately narrow, and an item clipped mid-word is
              a worse way to choose between forms than a wide menu. */}
          <SelectContent className="w-auto min-w-(--anchor-width) max-w-96">
            <SelectItem value={ALL}>{itemLabels[ALL]}</SelectItem>
            {forms.map((form) => (
              <SelectItem key={form.id} value={form.id}>
                {form.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </PageHeader>
  );
}

export default function Ask({ loaderData }: Route.ComponentProps) {
  const intl = useIntl();
  const { forms } = loaderData;
  const revalidator = useRevalidator();
  // `isLoaded` matters as much as `user`: Clerk resolves the session in the
  // browser after paint, and treating that moment as "signed out" is what made
  // this page accuse a correctly configured deployment of being misconfigured.
  const { user, isLoaded } = useUser();
  // The organization is half of whose conversation this is. Somebody in two
  // organizations is two different askers as far as history goes: a thread
  // about one org's forms has no business in the other's list.
  const { orgId } = useAuth();

  // Public, and served from the root loader so a client-side navigation here
  // still has it -- this route's `clientLoader` never touches the server.
  const rootData = useRouteLoaderData("root") as
    | {
        uraiWidgetToken?: string | null;
        uraiChatBaseUrl?: string | null;
        apiBaseUrl?: string | null;
      }
    | undefined;
  const uraiWidgetToken = rootData?.uraiWidgetToken;

  // The URL owns the context, so the builder can link straight into a
  // conversation about the form somebody is editing, and so the back button
  // undoes a change of subject. An id that names nothing resolves to null
  // rather than an error: the whole organization is a valid thing to ask about.
  const [searchParams] = useSearchParams();
  const requested = searchParams.get("form");
  const selected = forms.find((form) => form.id === requested) ?? null;
  // Memoised because the chat holds it as a memo dependency by identity: a
  // fresh object each render would rebuild the widget's vars on every render.
  const context: AskContext | null = useMemo(
    () => (selected ? { formId: selected.id, formTitle: selected.title } : null),
    [selected],
  );

  const onFormChanged = useCallback(() => {
    // The receipt for a write is the card the library puts in the chat -- the
    // outline with the change marked, or the form it published -- so this is
    // only housekeeping: it keeps the picker's titles honest when what the
    // agent changed was a title.
    revalidator.revalidate();
  }, [revalidator]);

  return (
    // This page owns exactly one viewport: `3.5rem` is the app shell's `h-14`
    // header above us, and the chat takes what is left. Without that the
    // composer sits below the fold and the page scrolls to reach it -- the one
    // thing a chat must not do.
    <div className="flex h-[calc(100svh-3.5rem)] flex-col">
      <div className="min-h-0 flex-1">
        {!uraiWidgetToken ? (
          <Centered id="ask.notConfigured" />
        ) : !isLoaded || !user || !orgId ? (
          // Clerk is still resolving, or has just stopped being signed in --
          // the layout redirects on the latter, so this is a moment, not a
          // state anybody sits in.
          <Centered id="ask.connecting" />
        ) : (
          <Suspense fallback={<Centered id="ask.connecting" />}>
            <AskChat
              context={context}
              widgetToken={uraiWidgetToken}
              // Undefined falls back to the widget's own default host.
              baseUrl={rootData?.uraiChatBaseUrl ?? undefined}
              apiBaseUrl={rootData?.apiBaseUrl ?? undefined}
              // Keyed on the same id the widget files threads under, so switching
              // organization remounts the chat: a new thread list, and a session
              // token minted for the organization now active rather than the last.
              key={`${orgId}:${user.id}`}
              // Clerk's org and user ids: opaque and unguessable, which is what
              // scopes a member's conversations. A sequential id or an email
              // would let somebody read another person's threads, and the user
              // id alone would show one organization's threads in another's.
              userId={`${orgId}:${user.id}`}
              onFormChanged={onFormChanged}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}

function Centered({ id }: { id: "ask.connecting" | "ask.notConfigured" }) {
  return (
    <div className="flex h-full items-center justify-center px-8 text-center">
      <p className="max-w-md text-sm text-muted-foreground">
        <FormattedMessage id={id} />
      </p>
    </div>
  );
}
