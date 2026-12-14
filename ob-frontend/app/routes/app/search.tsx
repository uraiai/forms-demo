// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState, type ReactNode } from "react";
import { Form as RouterForm, Link, useNavigation, useSearchParams } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";
import { Search as SearchIcon, X } from "lucide-react";

import { DocumentMatch, ResponsesNote } from "~/components/search/passages";
import { PageHeader } from "~/components/page-header";
import { SegmentedGroup, SegmentedLink } from "~/components/segmented";
import { Timestamp } from "~/components/timestamp";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { MIN_QUERY, clientSearch, searchable } from "~/lib/search";
import { serverSearch } from "~/lib/search.server";
import type { FormMatch, ResponseMatch, SearchRequest, SearchResult } from "~/lib/types";
import { intlFor } from "~/i18n";
import { FORM_STATUS, type MessageId } from "~/i18n/labels";
import type { Route } from "./+types/search";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "search.meta" }) }];
}

/** How many passages one page of the responses half holds. */
const PAGE = 20;

/**
 * The URL is the whole of this page's state, so the request is derived from it
 * rather than held anywhere. `null` means there is nothing to search for yet --
 * an empty box, or a term below the service's floor.
 */
function body(url: string): SearchRequest | null {
  const params = new URL(url).searchParams;
  const query = params.get("q") ?? "";
  if (!searchable(query)) return null;

  const scope = params.get("scope");
  const formId = params.get("form");
  const offset = Number(params.get("offset"));

  return {
    query: query.trim(),
    scope: scope === "forms" || scope === "responses" ? scope : "all",
    ...(formId && /^[0-9a-f-]{36}$/i.test(formId) ? { form_id: formId } : {}),
    limit: PAGE,
    ...(Number.isInteger(offset) && offset > 0 ? { offset } : {}),
  };
}

export async function loader(args: Route.LoaderArgs) {
  const request = body(args.request.url);
  return request ? await serverSearch(args, request) : null;
}

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const search = body(request.url);
  return search ? await clientSearch(search) : null;
}
clientLoader.hydrate = false as const;

export const handle = {
  header: () => (
    <PageHeader
      title={<FormattedMessage id="search.title" />}
      subtitle={<FormattedMessage id="search.subtitle" />}
    />
  ),
};

export default function SearchPage({ loaderData }: Route.ComponentProps) {
  const intl = useIntl();
  const [params, setParams] = useSearchParams();
  const navigation = useNavigation();
  const query = params.get("q") ?? "";
  const scope = params.get("scope") ?? "all";
  const formId = params.get("form");
  const offset = Math.max(0, Number(params.get("offset")) || 0);

  // The box is uncontrolled between navigations: it holds what is being typed,
  // and the URL holds what was searched. Syncing it back from the URL only when
  // the URL changes is what lets the Back button move the box without a
  // keystroke being swallowed mid-word.
  const [typed, setTyped] = useState(query);
  useEffect(() => setTyped(query), [query]);

  const busy = navigation.state === "loading";

  /** Every filter change restarts paging: an offset belongs to one result set. */
  const move = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    next.delete("offset");
    setParams(next, { replace: true });
  };

  return (
    <main className="w-full px-4 pt-2 sm:px-8 pb-10">
      <RouterForm
        method="get"
        onSubmit={(event) => {
          event.preventDefault();
          move("q", typed.trim() || null);
        }}
        className="flex max-w-2xl items-center gap-2"
      >
        <div className="relative flex-1">
          <SearchIcon
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.5}
          />
          <Input
            name="q"
            value={typed}
            autoFocus
            onChange={(event) => setTyped(event.target.value)}
            placeholder={intl.formatMessage({ id: "search.placeholder" })}
            aria-label={intl.formatMessage({ id: "search.placeholder" })}
            className="h-9 ps-8"
          />
        </div>
        <Button type="submit" disabled={!searchable(typed)}>
          <FormattedMessage id="search.submit" />
        </Button>
      </RouterForm>

      {formId && loaderData ? (
        <ScopeChip
          label={formTitle(loaderData, formId)}
          onClear={() => move("form", null)}
        />
      ) : null}

      {loaderData === null ? (
        <Empty query={query} />
      ) : (
        <>
          <div className="mt-6">
            <SegmentedGroup>
              <SegmentedLink
                to={href(params, "scope", null)}
                label={intl.formatMessage({ id: "search.scope.all" })}
                active={scope !== "forms" && scope !== "responses"}
              />
              {/* A count only where the half actually ran. Printing "Forms 0"
                  beside a scope that did not search forms says we looked and
                  found nothing, which is the one thing this envelope is built
                  not to say. */}
              <SegmentedLink
                to={href(params, "scope", "forms")}
                label={intl.formatMessage({ id: "search.scope.forms" })}
                count={
                  loaderData.searched.includes("forms")
                    ? loaderData.forms.length
                    : undefined
                }
                active={scope === "forms"}
              />
              <SegmentedLink
                to={href(params, "scope", "responses")}
                label={intl.formatMessage({ id: "search.scope.responses" })}
                count={
                  loaderData.searched.includes("responses")
                    ? loaderData.responses.results.length
                    : undefined
                }
                active={scope === "responses"}
              />
            </SegmentedGroup>
          </div>

          <div className={busy ? "opacity-60 transition-opacity" : undefined}>
            {scope !== "responses" ? (
              <Section titleId="search.forms.heading">
                {loaderData.searched.includes("forms") ? (
                  loaderData.forms.length > 0 ? (
                    <ul className="grid gap-2">
                      {loaderData.forms.map((form) => (
                        <FormRow key={form.id} form={form} />
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      <FormattedMessage id="search.forms.none" />
                    </p>
                  )
                ) : (
                  <p className="text-sm text-muted-foreground">
                    <FormattedMessage id="search.forms.notSearched" />
                  </p>
                )}
              </Section>
            ) : null}

            {scope !== "forms" ? (
              <Section titleId="search.responses.heading">
                {loaderData.responses.results.length > 0 ? (
                  <ul className="grid gap-2">
                    {loaderData.responses.results.map((match) => (
                      <ResponseRow
                        key={`${match.submission_id}:${match.document.id}`}
                        match={match}
                      />
                    ))}
                  </ul>
                ) : null}
                <ResponsesNote
                  available={loaderData.responses.available}
                  searched={loaderData.searched}
                  results={loaderData.responses.results.length}
                />
                <Pager
                  params={params}
                  offset={offset}
                  hasMore={loaderData.responses.has_more}
                />
              </Section>
            ) : null}
          </div>
        </>
      )}
    </main>
  );
}

function Empty({ query }: { query: string }) {
  return (
    <Card className="mt-6 max-w-2xl">
      <CardContent className="py-6 text-sm text-muted-foreground">
        {query.trim().length > 0 ? (
          <FormattedMessage id="search.tooShort" values={{ n: MIN_QUERY }} />
        ) : (
          <FormattedMessage id="search.prompt" />
        )}
      </CardContent>
    </Card>
  );
}

function Section({ titleId, children }: { titleId: MessageId; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <FormattedMessage id={titleId} />
      </h2>
      {children}
    </section>
  );
}

/**
 * A form hit names what matched in it. A title match and a question match are
 * different answers to "why is this here", and the question labels are the more
 * useful of the two -- "Certifications" says which part of the form to open.
 */
function FormRow({ form }: { form: FormMatch }) {
  return (
    <li>
      <Card className="py-0">
        <CardContent className="p-3">
          <Link to={`/app/forms/${form.id}`} className="group block">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium group-hover:underline">{form.title}</span>
              <Badge variant="secondary">
                <FormattedMessage id={FORM_STATUS[form.status]} />
              </Badge>
              {form.archived ? (
                <Badge variant="outline">
                  <FormattedMessage id="search.archived" />
                </Badge>
              ) : null}
            </span>
            {form.matched.fields.length > 0 ? (
              <span className="mt-1 block text-sm text-muted-foreground">
                <FormattedMessage
                  id="search.forms.questions"
                  values={{
                    n: form.matched.fields.length,
                    labels: form.matched.fields.join(", "),
                  }}
                />
              </span>
            ) : null}
            <span className="mt-1 block text-xs text-muted-foreground">
              <Timestamp iso={form.updated_at} />
            </span>
          </Link>
        </CardContent>
      </Card>
    </li>
  );
}

/**
 * A response hit names the person, not the document. Every hit has been
 * resolved back to a submission this organization owns, so linking straight to
 * that response is always a link the reader may follow.
 */
function ResponseRow({ match }: { match: ResponseMatch }) {
  return (
    <li>
      <Card className="py-0">
        <CardContent className="p-3">
          <Link
            to={`/app/forms/${match.form_id}/responses/${match.submission_id}`}
            className="group block"
          >
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="font-medium group-hover:underline">{match.email}</span>
              <span className="text-xs text-muted-foreground">{match.form_title}</span>
            </span>
            <DocumentMatch match={match} className="mt-1.5" />
          </Link>
        </CardContent>
      </Card>
    </li>
  );
}

function ScopeChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
      <FormattedMessage id="search.scopedToForm" values={{ title: label }} />
      <button
        type="button"
        onClick={onClear}
        className="inline-flex items-center rounded-sm p-0.5 hover:bg-muted"
      >
        <X className="size-3" strokeWidth={2} />
        <span className="sr-only">
          <FormattedMessage id="search.clearScope" />
        </span>
      </button>
    </p>
  );
}

/**
 * Offset paging over **passages**, not documents -- one document can contribute
 * several, so a full page can hold fewer rows than the limit asked for. There is
 * no page count because the index cannot report a match total honestly: it is
 * asked for one passage more than we wanted and says whether it was there.
 */
function Pager({
  params,
  offset,
  hasMore,
}: {
  params: URLSearchParams;
  offset: number;
  hasMore: boolean;
}) {
  if (offset === 0 && !hasMore) return null;

  return (
    <div className="mt-3 flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={offset === 0}
        nativeButton={false}
        render={
          <Link
            to={href(params, "offset", offset - PAGE > 0 ? String(offset - PAGE) : null)}
          />
        }
      >
        <FormattedMessage id="search.previous" />
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!hasMore}
        nativeButton={false}
        render={<Link to={href(params, "offset", String(offset + PAGE))} />}
      >
        <FormattedMessage id="search.next" />
      </Button>
    </div>
  );
}

/** One parameter changed, everything else kept. Changing a filter drops the offset. */
function href(params: URLSearchParams, key: string, value: string | null): string {
  const next = new URLSearchParams(params);
  if (value === null) next.delete(key);
  else next.set(key, value);
  if (key !== "offset") next.delete("offset");
  return `?${next}`;
}

/**
 * The scoped form's title, taken from the results rather than fetched. A form
 * scope narrows the *responses* half, so its title is on every response hit;
 * when nothing matched there is no title to show and the id is not worth
 * printing at somebody.
 */
function formTitle(result: SearchResult, formId: string): string {
  return (
    result.responses.results.find((match) => match.form_id === formId)?.form_title ??
    result.forms.find((form) => form.id === formId)?.title ??
    ""
  );
}
