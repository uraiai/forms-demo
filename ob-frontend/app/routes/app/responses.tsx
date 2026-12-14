// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import { Link, useNavigation, useSearchParams, type UIMatch } from "react-router";
import { Download, ChartNoAxesColumn, Mail, Search as SearchIcon, X } from "lucide-react";

import { AnswerCell } from "~/components/submissions/answer-view";
import { PageHeader } from "~/components/page-header";
import { DocumentMatch, ResponsesNote } from "~/components/search/passages";
import { SegmentedGroup, SegmentedLink } from "~/components/segmented";
import { fileIndex } from "~/lib/files";
import { Timestamp } from "~/components/timestamp";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "~/components/ui/table";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import { bySubmission, clientSearch, searchable } from "~/lib/search";
import { serverSearch } from "~/lib/search.server";
import { cn } from "~/lib/utils";
import type {
  Attachment,
  ResponseColumn,
  ResponseMatch,
  SubmissionList,
  SubmissionSummary,
} from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import { SUBMISSION_STATUS } from "~/i18n/labels";
import type { Route } from "./+types/responses";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage({ id: "responses.meta" }, { title: loaderData.form.title })
        : intl.formatMessage({ id: "responses.metaFallback" }),
    },
  ];
}

/**
 * `routes::submissions::list` pages at 200, and a match can be on any page. A
 * search therefore asks for the whole form in one go, up to the endpoint's own
 * ceiling -- the responses half returns at most 100 passages, so this covers
 * every form that is not already too large for this table to draw.
 */
const SEARCH_LIMIT = 1000;

/** The status filter and page offset, ignored unless they are meaningful. */
function query(url: string): string {
  const from = new URL(url).searchParams;
  const to = new URLSearchParams();

  const status = from.get("status");
  if (status === "submitted" || status === "in_progress") to.set("status", status);

  // Paging and searching are two ways of choosing which rows are on screen, and
  // only one of them can be in charge. A query takes the whole form and drops
  // the offset with it.
  if (searchable(from.get("q"))) {
    to.set("limit", String(SEARCH_LIMIT));
    return `?${to}`;
  }

  const offset = Number(from.get("offset"));
  if (Number.isInteger(offset) && offset > 0) to.set("offset", String(offset));

  return to.size > 0 ? `?${to}` : "";
}

/** The term, or null when there is nothing worth sending to the service. */
function term(url: string): string | null {
  const q = new URL(url).searchParams.get("q");
  return searchable(q) ? q.trim() : null;
}

export async function loader(args: Route.LoaderArgs) {
  const q = term(args.request.url);
  const [list, search] = await Promise.all([
    serverApiFetch<SubmissionList>(
      args,
      `/api/forms/${args.params.formId}/submissions${query(args.request.url)}`,
    ),
    q === null
      ? null
      : serverSearch(args, {
          query: q,
          scope: "responses",
          form_id: args.params.formId,
          limit: 100,
        }),
  ]);
  return { ...list, search };
}

export async function clientLoader({ params, request }: Route.ClientLoaderArgs) {
  const q = term(request.url);
  const [list, search] = await Promise.all([
    clientApiFetch<SubmissionList>(
      `/api/forms/${params.formId}/submissions${query(request.url)}`,
    ),
    q === null
      ? null
      : clientSearch({
          query: q,
          scope: "responses",
          form_id: params.formId,
          limit: 100,
        }),
  ]);
  return { ...list, search };
}
clientLoader.hydrate = false as const;

export const handle = {
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => (
    <ResponsesHeader match={match} />
  ),
};

function ResponsesHeader({ match }: { match: UIMatch<Route.ComponentProps["loaderData"]> }) {
  const intl = useIntl();
  const base = `/app/forms/${match.params.formId}`;

  return (
    <PageHeader
      back={{ to: base, labelId: "responses.backToBuilder" }}
      title={<FormattedMessage id="responses.title" />}
      subtitle={match.loaderData?.form.title}
    >
      {/* Each keeps its icon and drops its label below `lg`. Three labelled
          buttons cannot share a phone-width bar with a title, and the icon is
          the half that survives the trim -- the `aria-label` carries the
          meaning either way. */}
      <Button
        variant="outline"
        aria-label={intl.formatMessage({ id: "responses.invitations" })}
        nativeButton={false}
        render={<Link to={`${base}/invites`} />}
      >
        <Mail className="size-4" strokeWidth={1.5} />
        <span className="hidden lg:inline">
          <FormattedMessage id="responses.invitations" />
        </span>
      </Button>
      <Button
        variant="outline"
        aria-label={intl.formatMessage({ id: "responses.analytics" })}
        nativeButton={false}
        render={<Link to={`${base}/analytics`} />}
      >
        <ChartNoAxesColumn className="size-4" strokeWidth={1.5} />
        <span className="hidden lg:inline">
          <FormattedMessage id="responses.analytics" />
        </span>
      </Button>
      {/* A plain link, not a fetch: the export is same-origin, so the browser
          sends Clerk's session cookie and saves the file itself. */}
      <Button
        variant="outline"
        aria-label={intl.formatMessage({ id: "responses.csv" })}
        nativeButton={false}
        render={<a href={`/api/forms/${match.params.formId}/export.csv`} download />}
      >
        <Download className="size-4" strokeWidth={1.5} />
        <span className="hidden lg:inline">
          <FormattedMessage id="responses.csv" />
        </span>
      </Button>
    </PageHeader>
  );
}

export default function Responses({ loaderData, params }: Route.ComponentProps) {
  const intl = useIntl();
  const { form, columns, counts, page, search } = loaderData;
  const files = fileIndex(loaderData.attachments);
  const base = `/app/forms/${params.formId}`;
  // NavLink's own active state matches on pathname alone, and these three
  // filters differ only by search parameter -- so the active one is worked out
  // here instead.
  const status = useSearchParams()[0].get("status");

  // One person can contribute several hits -- their answers and two uploads are
  // three documents about one response -- and this table draws one row each.
  const matches = search ? bySubmission(search.responses.results) : null;
  const submissions = matches
    ? loaderData.submissions.filter((submission) => matches.has(submission.id))
    : loaderData.submissions;

  return (
    <main className="w-full px-4 pt-2 sm:px-8 pb-10">
      <div className="flex flex-wrap items-center gap-3">
      <SegmentedGroup>
        <SegmentedLink
          to={`${base}/responses`}
          label={intl.formatMessage({ id: "responses.filter.all" })}
          count={counts.total}
          active={status !== "submitted" && status !== "in_progress"}
        />
        <SegmentedLink
          to={`${base}/responses?status=submitted`}
          label={intl.formatMessage({ id: "responses.filter.submitted" })}
          count={counts.submitted}
          active={status === "submitted"}
        />
        <SegmentedLink
          to={`${base}/responses?status=in_progress`}
          label={intl.formatMessage({ id: "responses.filter.inProgress" })}
          count={counts.in_progress}
          active={status === "in_progress"}
        />
      </SegmentedGroup>
        <SearchBox />
      </div>

      {search ? (
        <div className="mt-3">
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="search.matches"
              values={{ n: submissions.length, total: counts.total }}
            />
          </p>
          <ResponsesNote
            available={search.responses.available}
            searched={search.searched}
            results={search.responses.results.length}
            className="mt-1"
          />
        </div>
      ) : null}

      {counts.total === 0 ? (
        <Card className="mt-6">
          <CardContent className="py-6 text-sm text-muted-foreground">
            <FormattedMessage id="responses.emptyNobody" />{" "}
            <FormattedMessage
              id="responses.emptyInvite"
              values={{
                a: (chunks) => (
                  <Link to={`${base}/invites`} className="underline">
                    {chunks}
                  </Link>
                ),
              }}
            />
          </CardContent>
        </Card>
      ) : submissions.length === 0 ? (
        search ? null : (
          <p className="mt-6 text-sm text-muted-foreground">
            <FormattedMessage id="responses.emptyForStatus" />
          </p>
        )
      ) : (
        <Card className="mt-6 py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-56">Respondent</TableHead>
                <TableHead className="min-w-28">Status</TableHead>
                <TableHead className="min-w-24">Answered</TableHead>
                {columns.map((column) => (
                  <TableHead key={column.field_id} className="min-w-44">
                    <ColumnHead column={column} />
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {submissions.map((submission) => (
                <Row
                  key={submission.id}
                  base={base}
                  formId={params.formId}
                  submission={submission}
                  columns={columns}
                  files={files}
                  matches={matches?.get(submission.id)}
                />
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {submissions.length > 0 && !search ? (
        <div className="mt-3 flex items-center justify-between gap-4">
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="responses.showing"
              values={{ from: page.offset + 1, to: page.offset + submissions.length }}
            />
          </p>
          <Pager
            status={status}
            page={page}
            returned={submissions.length}
            base={`${base}/responses`}
          />
        </div>
      ) : null}
    </main>
  );
}

/**
 * The form-scoped search box.
 *
 * It searches the *responses* half only, and only this form's: what people
 * wrote and uploaded, not what the form asks. Somebody looking at one form's
 * responses is asking about the people in the table, and a hit on the form's
 * own question labels would return the page they are already on.
 *
 * Debounced into the URL rather than submitted, because the result is a filter
 * on a table already on screen -- and `replace` so a search does not leave one
 * history entry per keystroke.
 */
function SearchBox() {
  const intl = useIntl();
  const [params, setParams] = useSearchParams();
  const navigation = useNavigation();
  const searched = params.get("q") ?? "";
  const [typed, setTyped] = useState(searched);

  useEffect(() => setTyped(searched), [searched]);

  useEffect(() => {
    if (typed === searched) return;
    // Below the floor, an empty box and a half-typed word are the same thing:
    // no query. Clearing is immediate in effect, debounced like the rest.
    const next = new URLSearchParams(params);
    if (searchable(typed)) next.set("q", typed.trim());
    else next.delete("q");
    next.delete("offset");

    const timer = setTimeout(() => setParams(next, { replace: true }), 300);
    return () => clearTimeout(timer);
    // `params` is read inside the timer rather than tracked: it changes as a
    // *result* of this effect, and depending on it would re-arm the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, searched]);

  return (
    <div className="relative ms-auto w-full sm:w-64">
      <SearchIcon
        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.5}
      />
      <Input
        type="search"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        placeholder={intl.formatMessage({ id: "search.inResponses" })}
        aria-label={intl.formatMessage({ id: "search.inResponses" })}
        className={cn("h-8 ps-8 pe-8", navigation.state === "loading" && "opacity-70")}
      />
      {typed.length > 0 ? (
        <button
          type="button"
          onClick={() => setTyped("")}
          aria-label={intl.formatMessage({ id: "search.clear" })}
          className="absolute end-1.5 top-1/2 -translate-y-1/2 rounded-sm p-1 text-muted-foreground hover:bg-muted"
        >
          <X className="size-3.5" strokeWidth={2} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * A question a later version renamed keeps one column, so the header carries
 * the newest wording. One that a later version dropped or changed shape says so
 * rather than quietly aggregating two different questions.
 */
function ColumnHead({ column }: { column: ResponseColumn }) {
  const intl = useIntl();
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="truncate" title={column.label}>
        {column.label}
      </span>
      {!column.in_current_version ? (
        <Badge variant="outline" title={intl.formatMessage({ id: "responses.retiredTitle" })}>
          <FormattedMessage id="responses.retired" />
        </Badge>
      ) : null}
      {column.diverged ? (
        <Badge
          variant="outline"
          title={intl.formatMessage({ id: "responses.changedTitle" })}
        >
          <FormattedMessage id="responses.changed" />
        </Badge>
      ) : null}
    </span>
  );
}

function Row({
  base,
  formId,
  submission,
  columns,
  files,
  matches,
}: {
  base: string;
  formId: string;
  submission: SubmissionSummary;
  columns: ResponseColumn[];
  files: Map<string, Attachment>;
  /** Why this row survived a search, when a search is what put it here. */
  matches?: ResponseMatch[];
}) {
  const intl = useIntl();
  const revoked = submission.invitation_status === "revoked";
  const links = {
    files,
    hrefFor: (id: string) =>
      `/api/forms/${formId}/submissions/${submission.id}/attachments/${id}`,
  };

  return (
    <TableRow className={cn(revoked && "opacity-60")}>
      <TableCell>
        <Link
          to={`${base}/responses/${submission.id}`}
          className="font-medium hover:underline"
        >
          {submission.email}
        </Link>
        <p className="text-xs text-muted-foreground">
          <FormattedMessage id="responses.version" values={{ version: submission.version }} />
          {revoked ? <FormattedMessage id="responses.invitationRevoked" /> : null}
        </p>
        {/* `max-w` because a table cell sizes to its content: an unbounded
            passage widens this column until every other one is off-screen. The
            same reason the answer cells below carry one. */}
        {matches?.map((match) => (
          <DocumentMatch
            key={match.document.id}
            match={match}
            limit={1}
            className="mt-2 max-w-72"
          />
        ))}
      </TableCell>
      <TableCell>
        <Badge variant={submission.status === "submitted" ? "default" : "secondary"}>
          <FormattedMessage id={SUBMISSION_STATUS[submission.status]} />
        </Badge>
        <p className="mt-1 text-xs text-muted-foreground">
          <Timestamp iso={latestActivity(submission)} fallback={intl.formatMessage({ id: "responses.notStarted" })} />
        </p>
      </TableCell>
      <TableCell className="tabular-nums text-muted-foreground">
        <FormattedMessage
          id="responses.answeredOf"
          values={{ answered: submission.answered, questions: submission.questions }}
        />
      </TableCell>
      {columns.map((column) => (
        <TableCell key={column.field_id} className="max-w-64">
          <AnswerCell
            answer={submission.answers[column.field_id]}
            options={column.options}
            links={links}
          />
        </TableCell>
      ))}
    </TableRow>
  );
}

/**
 * Offset paging. Deliberately not a page-number list: the count that bounds it
 * is the count for the *filter*, and a "last page" link would be wrong the
 * moment someone submits while you are reading.
 */
function Pager({
  status,
  page,
  returned,
  base,
}: {
  status: string | null;
  page: { limit: number; offset: number };
  returned: number;
  base: string;
}) {
  const link = (offset: number) => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (offset > 0) params.set("offset", String(offset));
    return params.size > 0 ? `${base}?${params}` : base;
  };

  const back = Math.max(page.offset - page.limit, 0);
  const more = returned === page.limit;

  if (page.offset === 0 && !more) return null;

  return (
    <div className="flex shrink-0 items-center gap-2">
      {page.offset > 0 ? (
        <Link to={link(back)} className="text-sm underline">
          <FormattedMessage id="common.previous" />
        </Link>
      ) : null}
      {more ? (
        <Link to={link(page.offset + page.limit)} className="text-sm underline">
          <FormattedMessage id="common.next" />
        </Link>
      ) : null}
    </div>
  );
}

/** The most recent thing that happened, which is what a reader is scanning for. */
function latestActivity(submission: SubmissionSummary): string | null {
  return submission.submitted_at ?? submission.last_saved_at ?? submission.first_opened_at;
}
