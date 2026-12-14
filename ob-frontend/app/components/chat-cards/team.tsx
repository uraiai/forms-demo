// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Link } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";
import { TriangleAlert } from "lucide-react";
import type { DisplayComponentProps, UraiChatDisplayComponents } from "@uraiai/chat-widget-react/ui";

import { Badge } from "~/components/ui/badge";
import { BarList } from "~/components/submissions/bar-list";
import { Markdown } from "~/components/markdown";
import type {
  Analytics,
  Board,
  CardDetail,
  FormDetail,
  SubmissionDetail,
  SubmissionsOverview,
} from "~/lib/types";

import {
  paths,
  parseBoardCard,
  parseFormCard,
  parseFormList,
  parseFormOutline,
  parseQuestionStats,
  parseResponseList,
} from "./contract";
import { useCardData, useCardDataAll, type CardData } from "./data";
import { CardFrame, CardLink, CardLoading, CardReply, CardUnavailable } from "./shell";
import { fieldTitle } from "~/lib/field-kinds";

/**
 * The cards the team-side agents can show: Ask Forms, and the analyst beside a
 * response. Each takes ids, reads what it shows with the member's own session,
 * and links into the app.
 */

/** Loading, gone and failed look the same on every card. */
function Pending({ data }: { data: CardData<unknown> }) {
  if (data.state === "loading") return <CardLoading />;
  return (
    <CardUnavailable>
      <FormattedMessage
        id={data.state === "missing" ? "chatCards.missing" : "chatCards.failed"}
      />
    </CardUnavailable>
  );
}

function Invalid() {
  return (
    <CardUnavailable>
      <FormattedMessage id="chatCards.invalid" />
    </CardUnavailable>
  );
}

function FormStatus({ form, draft }: { form: FormDetail["form"]; draft: boolean }) {
  return (
    <>
      {form.archived_at ? (
        <Badge variant="outline">
          <FormattedMessage id="forms.archived" />
        </Badge>
      ) : null}
      {draft && form.status !== "draft" ? (
        <Badge variant="outline">
          <FormattedMessage id="chatCards.form.unpublished" />
        </Badge>
      ) : null}
      <Badge variant={form.status === "published" ? "default" : "secondary"}>
        <FormattedMessage id={`enum.formStatus.${form.status}`} />
      </Badge>
    </>
  );
}

// --- FormCard ---------------------------------------------------------------

function FormCard({ props, sendMessage }: DisplayComponentProps) {
  const parsed = parseFormCard(props);
  const detail = useCardData<FormDetail>(parsed ? `/api/forms/${parsed.formId}` : null);
  const analytics = useCardData<Analytics>(parsed ? `/api/forms/${parsed.formId}/analytics` : null);
  const intl = useIntl();

  if (!parsed) return <Invalid />;
  if (detail.state !== "ready") return <Pending data={detail} />;

  const { form, draft } = detail.data;
  const funnel = analytics.state === "ready" ? analytics.data.funnel : null;

  return (
    <CardFrame
      title={form.title}
      aside={<FormStatus form={form} draft={draft !== null} />}
      footer={
        <>
          <CardLink to={paths.builder(form.id)}>
            <FormattedMessage id="chatCards.link.builder" />
          </CardLink>
          <CardLink to={paths.responses(form.id)}>
            <FormattedMessage id="chatCards.link.responses" />
          </CardLink>
          <CardLink to={paths.analytics(form.id)}>
            <FormattedMessage id="chatCards.link.analytics" />
          </CardLink>
          <CardLink to={paths.invites(form.id)}>
            <FormattedMessage id="chatCards.link.invites" />
          </CardLink>
          <CardLink to={paths.ask(form.id)}>
            <FormattedMessage id="chatCards.link.focus" />
          </CardLink>
          <CardReply
            sendMessage={sendMessage}
            text={intl.formatMessage({ id: "chatCards.form.askUnfinished" }, { title: form.title })}
          >
            <FormattedMessage id="chatCards.form.unfinished" />
          </CardReply>
        </>
      }
    >
      {funnel ? (
        <dl className="grid grid-cols-4 gap-2">
          {(["invited", "opened", "started", "submitted"] as const).map((step) => (
            <div key={step}>
              <dt className="text-xs text-muted-foreground">
                <FormattedMessage id={`chatCards.funnel.${step}`} />
              </dt>
              <dd className="mt-0.5 text-base tabular-nums">{intl.formatNumber(funnel[step])}</dd>
            </div>
          ))}
        </dl>
      ) : form.description ? (
        <Markdown teaser className="line-clamp-2 text-muted-foreground">
          {form.description}
        </Markdown>
      ) : null}
    </CardFrame>
  );
}

// --- FormList ---------------------------------------------------------------

function FormList({ props }: DisplayComponentProps) {
  const parsed = parseFormList(props);
  // One read for every row: the Submissions overview already carries each
  // form with its counts, so twenty forms cost one request rather than twenty.
  const overview = useCardData<SubmissionsOverview>(parsed ? "/api/submissions" : null);
  const intl = useIntl();

  if (!parsed) return <Invalid />;
  if (overview.state !== "ready") return <Pending data={overview} />;

  const byId = new Map(overview.data.forms.map((row) => [row.form.id, row]));
  // In the order the agent chose, which is usually the order it is talking in.
  const rows = parsed.formIds.flatMap((id) => byId.get(id) ?? []);
  if (rows.length === 0) return <Pending data={{ state: "missing" }} />;

  return (
    <CardFrame
      title={<FormattedMessage id="chatCards.formList.title" values={{ count: rows.length }} />}
    >
      <ul className="-mx-1 divide-y">
        {rows.map(({ form, submitted, in_progress }) => (
          <li key={form.id} className="flex items-center gap-3 px-1 py-2">
            <div className="min-w-0 flex-1">
              <CardLink to={paths.builder(form.id)}>
                <span className="truncate">{form.title}</span>
              </CardLink>
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="chatCards.formList.counts"
                  values={{ submitted, inProgress: in_progress }}
                />
              </p>
            </div>
            <Badge variant={form.status === "published" ? "default" : "secondary"}>
              <FormattedMessage id={`enum.formStatus.${form.status}`} />
            </Badge>
            <CardLink to={paths.responses(form.id)}>
              {intl.formatMessage({ id: "chatCards.link.responses" })}
            </CardLink>
          </li>
        ))}
      </ul>
    </CardFrame>
  );
}

// --- FormOutline ------------------------------------------------------------

function FormOutline({ props }: DisplayComponentProps) {
  const parsed = parseFormOutline(props);
  const detail = useCardData<FormDetail>(parsed ? `/api/forms/${parsed.formId}` : null);
  const intl = useIntl();

  if (!parsed) return <Invalid />;
  if (detail.state !== "ready") return <Pending data={detail} />;

  const { form, draft, published_version } = detail.data;
  // The draft is what is being designed; once it is published there is no
  // draft, and the published version *is* what the edit became.
  const version = draft ?? published_version;
  if (!version) return <Pending data={{ state: "missing" }} />;

  const highlight = new Set(parsed.highlight);
  // Ids that have since been removed again would claim a change nobody can see.
  const present = version.schema.sections.flatMap((s) => s.fields).filter((f) => highlight.has(f.id));

  return (
    <CardFrame
      title={form.title}
      aside={
        <Badge variant="outline">
          {draft ? (
            <FormattedMessage id="chatCards.outline.draft" />
          ) : (
            <FormattedMessage id="chatCards.outline.published" values={{ version: version.version }} />
          )}
        </Badge>
      }
      footer={
        <>
          <CardLink to={paths.builder(form.id)}>
            <FormattedMessage id="chatCards.link.builder" />
          </CardLink>
          <CardLink to={paths.preview(form.id)}>
            <FormattedMessage id="chatCards.link.preview" />
          </CardLink>
        </>
      }
    >
      {present.length || parsed.removed ? (
        // Two statements rather than one sentence assembled from parts, so each
        // translates on its own.
        <p className="mb-2 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {present.length ? (
            <span>
              <FormattedMessage id="chatCards.outline.changed" values={{ count: present.length }} />
            </span>
          ) : null}
          {parsed.removed ? (
            <span>
              <FormattedMessage id="chatCards.outline.removed" values={{ count: parsed.removed }} />
            </span>
          ) : null}
        </p>
      ) : null}
      <ol className="max-h-80 space-y-3 overflow-y-auto">
        {version.schema.sections.map((section) => (
          <li key={section.id}>
            <p className="text-xs font-medium text-muted-foreground">{section.title}</p>
            <ul className="mt-1 space-y-0.5">
              {section.fields.map((field) => (
                <li key={field.id}>
                  <Link
                    to={paths.builder(form.id, field.id)}
                    className={
                      highlight.has(field.id)
                        ? "flex items-baseline gap-2 rounded-md bg-muted px-1.5 py-0.5 font-medium"
                        : "flex items-baseline gap-2 rounded-md px-1.5 py-0.5 hover:bg-muted/60"
                    }
                  >
                    <span className="min-w-0 flex-1 truncate">{fieldTitle(field)}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {intl.formatMessage({ id: `fieldKind.${field.type}` })}
                      {field.required ? " *" : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </CardFrame>
  );
}

// --- ResponseList -----------------------------------------------------------

/** Rows drawn; the rest are a link to the responses table, which is built for more. */
const RESPONSE_ROWS = 10;

function ResponseList({ props }: DisplayComponentProps) {
  const parsed = parseResponseList(props);
  const shown = parsed?.submissionIds.slice(0, RESPONSE_ROWS) ?? [];
  const rows = useCardDataAll<SubmissionDetail>(
    parsed ? shown.map((id) => `/api/forms/${parsed.formId}/submissions/${id}`) : [],
  );

  if (!parsed) return <Invalid />;
  if (rows.state !== "ready") return <Pending data={rows} />;

  const found = rows.data.filter((row): row is SubmissionDetail => row !== null);
  if (found.length === 0) return <Pending data={{ state: "missing" }} />;
  const more = parsed.submissionIds.length - shown.length;

  return (
    <CardFrame
      title={parsed.caption ?? found[0].form.title}
      aside={
        <span className="text-xs text-muted-foreground tabular-nums">
          <FormattedMessage
            id="chatCards.responses.count"
            values={{ count: parsed.submissionIds.length }}
          />
        </span>
      }
      footer={
        <CardLink to={paths.responses(parsed.formId)}>
          {more > 0 ? (
            <FormattedMessage id="chatCards.responses.more" values={{ count: more }} />
          ) : (
            <FormattedMessage id="chatCards.link.responses" />
          )}
        </CardLink>
      }
    >
      <ul className="-mx-1 divide-y">
        {found.map(({ submission }) => (
          <li key={submission.id} className="flex items-center gap-3 px-1 py-1.5">
            <div className="min-w-0 flex-1">
              <CardLink to={paths.response(parsed.formId, submission.id)}>
                <span className="truncate">{submission.email}</span>
              </CardLink>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              <FormattedMessage
                id="chatCards.responses.progress"
                values={{ answered: submission.answered, questions: submission.questions }}
              />
            </span>
            <Badge variant={submission.status === "submitted" ? "default" : "secondary"}>
              <FormattedMessage id={`enum.submissionStatus.${submission.status}`} />
            </Badge>
          </li>
        ))}
      </ul>
    </CardFrame>
  );
}

// --- QuestionStats ----------------------------------------------------------

function QuestionStats({ props }: DisplayComponentProps) {
  const parsed = parseQuestionStats(props);
  const analytics = useCardData<Analytics>(parsed ? `/api/forms/${parsed.formId}/analytics` : null);
  const intl = useIntl();

  if (!parsed) return <Invalid />;
  if (analytics.state !== "ready") return <Pending data={analytics} />;

  const field = analytics.data.fields.find((f) => f.field_id === parsed.fieldId);
  if (!field) return <Pending data={{ state: "missing" }} />;
  const submitted = analytics.data.counts.submitted;

  return (
    <CardFrame
      title={field.label}
      aside={
        <span className="text-xs text-muted-foreground tabular-nums">
          <FormattedMessage
            id="chatCards.question.answered"
            values={{ answered: field.answered, submitted }}
          />
        </span>
      }
      footer={
        <CardLink to={paths.analytics(parsed.formId)}>
          <FormattedMessage id="chatCards.link.analytics" />
        </CardLink>
      }
    >
      {field.diverged ? (
        // Counts still group by option id, so the chart stands -- but the
        // question moved between versions, and saying so is what makes that
        // safe to read. The analytics page does the same.
        <p className="mb-3 flex items-start gap-2 text-xs text-muted-foreground">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <FormattedMessage id="analytics.diverged" />
        </p>
      ) : null}
      {field.distribution ? (
        <BarList bars={field.distribution} total={field.answered} />
      ) : field.numeric ? (
        <p className="text-sm">
          <FormattedMessage
            id="chatCards.question.numeric"
            values={{
              median: intl.formatNumber(field.numeric.median, { maximumFractionDigits: 2 }),
              min: intl.formatNumber(field.numeric.min, { maximumFractionDigits: 2 }),
              max: intl.formatNumber(field.numeric.max, { maximumFractionDigits: 2 }),
            }}
          />
        </p>
      ) : field.date_range ? (
        <p className="text-sm">
          <FormattedMessage
            id="analytics.dateRange"
            values={{ min: field.date_range.min, max: field.date_range.max }}
          />
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage id="chatCards.question.freeText" />
        </p>
      )}
    </CardFrame>
  );
}

// --- BoardCard --------------------------------------------------------------

function BoardCard({ props }: DisplayComponentProps) {
  const parsed = parseBoardCard(props);
  const detail = useCardData<CardDetail>(
    parsed ? `/api/projects/${parsed.projectId}/cards/${parsed.cardId}` : null,
  );
  // The column and label names live on the board, not the card.
  const board = useCardData<Board>(parsed ? `/api/projects/${parsed.projectId}` : null);

  if (!parsed) return <Invalid />;
  if (detail.state !== "ready") return <Pending data={detail} />;
  if (board.state !== "ready") return <Pending data={board} />;

  const { card, notes } = detail.data;
  const stage = board.data.stages.find((s) => s.id === card.stage_id);
  const labels = board.data.labels.filter((l) => card.label_ids.includes(l.id));
  const latest = notes.at(-1);

  return (
    <CardFrame
      title={card.email}
      aside={
        card.priority !== "none" ? (
          <Badge variant={card.priority === "urgent" ? "destructive" : "outline"}>
            <FormattedMessage id={`enum.priority.${card.priority}`} />
          </Badge>
        ) : null
      }
      footer={
        <CardLink to={paths.board(parsed.projectId, card.id)}>
          <FormattedMessage id="chatCards.board.open" values={{ project: board.data.project.name }} />
        </CardLink>
      }
    >
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="chatCards.board.where"
          values={{
            form: card.form_title,
            stage: stage?.name ?? "",
            hasStage: stage ? "yes" : "no",
          }}
        />
      </p>
      {labels.length ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {labels.map((label) => (
            <Badge key={label.id} variant="secondary">
              {label.name}
            </Badge>
          ))}
        </div>
      ) : null}
      {latest ? <p className="mt-2 line-clamp-2 text-sm">{latest.body}</p> : null}
    </CardFrame>
  );
}

/**
 * Name → component, as the widget's `displayComponents` prop.
 *
 * Module-level so its identity never changes: the widget compares its props by
 * identity, and a fresh object each render would rebuild the transcript.
 */
export const TEAM_DISPLAY_COMPONENTS: UraiChatDisplayComponents = {
  FormCard,
  FormList,
  FormOutline,
  ResponseList,
  QuestionStats,
  BoardCard,
};
