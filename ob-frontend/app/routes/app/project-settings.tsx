// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import { Link, useRevalidator, type UIMatch } from "react-router";
import { Plus, Trash2, Unlink, X } from "lucide-react";
import { toast } from "sonner";

import { LABEL_COLORS, SWATCH_CLASS } from "~/components/board/label-chip";
import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { apiFetch as clientApiFetch, ApiError } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import { cn } from "~/lib/utils";
import type {
  Board,
  FormSummary,
  LabelColor,
  LifecycleStatus,
  ProjectFunnel,
} from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import { formatDuration } from "~/i18n/format";
import { LIFECYCLE, LIFECYCLE_HELP, STAGE_KIND } from "~/i18n/labels";
import type { Route } from "./+types/project-settings";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage({ id: "projectSettings.meta" }, { name: loaderData.board.project.name })
        : intl.formatMessage({ id: "projectSettings.metaFallback" }),
    },
  ];
}



interface Data {
  board: Board;
  forms: FormSummary[];
  funnel: ProjectFunnel;
}

async function load(
  fetch: <T>(path: string) => Promise<T>,
  projectId: string,
): Promise<Data> {
  const [board, forms, funnel] = await Promise.all([
    fetch<Board>(`/api/projects/${projectId}`),
    fetch<{ forms: FormSummary[] }>("/api/forms"),
    fetch<ProjectFunnel>(`/api/projects/${projectId}/funnel`),
  ]);
  return { board, forms: forms.forms, funnel };
}

export async function loader(args: Route.LoaderArgs) {
  return load((path) => serverApiFetch(args, path), args.params.projectId);
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  return load((path) => clientApiFetch(path), params.projectId);
}
clientLoader.hydrate = false as const;

export const handle = {
  header: (match: UIMatch<Route.ComponentProps["loaderData"]>) => (
    <PageHeader
      back={{ to: `/app/projects/${match.params.projectId}`, labelId: "projectSettings.backToBoard" }}
      title={<FormattedMessage id="projectSettings.title" />}
      subtitle={match.loaderData?.board.project.name}
    />
  ),
};

export default function ProjectSettings({ loaderData, params }: Route.ComponentProps) {
  const { board, forms, funnel } = loaderData;
  const { projectId } = params;
  const revalidator = useRevalidator();
  const intl = useIntl();
  const [busy, setBusy] = useState(false);

  const columns = board.stages.filter((stage) => stage.archived_at === null);
  const mappedTo = (status: LifecycleStatus) =>
    board.stage_statuses.find((entry) => entry.status === status)?.stage_id ?? null;

  /** Statuses in no column at all: their cards sit in the board's tray. */
  const hidden = board.lifecycle_statuses.filter((status) => mappedTo(status) === null);

  async function call(path: string, init: RequestInit, failure: string) {
    setBusy(true);
    try {
      await clientApiFetch(path, init);
      revalidator.revalidate();
      return true;
    } catch (error) {
      const message =
        error instanceof ApiError
          ? (error.issues?.[0]?.message ?? failure)
          : failure;
      toast.error(message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** The mapping is sent whole, because hide/rename/combine are edits to the
   *  arrangement rather than to one status. Giving a status to a column is
   *  therefore also what takes it away from whichever column had it — the
   *  `(project_id, status)` primary key is what makes that a guarantee. */
  function remap(status: LifecycleStatus, stageId: string | null) {
    const next = board.stage_statuses
      .filter((entry) => entry.status !== status)
      .map((entry) => ({ status: entry.status, stage_id: entry.stage_id }));
    if (stageId) next.push({ status, stage_id: stageId });

    return call(
      `/api/projects/${projectId}/stage-statuses`,
      { method: "PUT", body: JSON.stringify({ mapping: next }) },
      intl.formatMessage({ id: "projectSettings.remapFailed" }),
    );
  }

  /** Deleting a tag cascades through `card_labels`, so it silently un-tags
   *  every card carrying it. The board is already loaded here, so the
   *  confirmation can say how many rather than warn in the abstract. */
  function deleteTag(id: string, name: string) {
    const cards = board.cards.filter((card) => card.label_ids.includes(id)).length;
    const confirmed = window.confirm(
      intl.formatMessage({ id: "projectSettings.tags.deleteConfirm" }, { name, cards }),
    );
    if (!confirmed) return;

    call(
      `/api/projects/${projectId}/labels/${id}`,
      { method: "DELETE" },
      intl.formatMessage({ id: "projectSettings.tags.deleteFailed" }),
    );
  }

  async function detach(formId: string, title: string) {
    const ok = await clientApiFetch(`/api/projects/${projectId}/forms/${formId}`, {
      method: "DELETE",
    })
      .then(() => true)
      .catch(async (error) => {
        // The service refuses while cards exist and says exactly what would go,
        // so the confirmation can be specific rather than scary.
        if (error instanceof ApiError && error.code === "form_has_cards") {
          const cards = Number(error.details?.cards ?? 0);
          const notes = Number(error.details?.notes ?? 0);
          const confirmed = window.confirm(
            intl.formatMessage({ id: "projectSettings.detachConfirm" }, { title, cards, notes }),
          );
          if (!confirmed) return false;
          await clientApiFetch(
            `/api/projects/${projectId}/forms/${formId}?discard_cards=true`,
            { method: "DELETE" },
          );
          return true;
        }
        throw error;
      });

    if (ok) revalidator.revalidate();
  }

  const attachable = forms.filter(
    (form) => !board.forms.some((attached) => attached.id === form.id),
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 pt-2 sm:px-8 pb-10">

      <section className="space-y-3">
        <div>
          <h2 className="font-medium">
            <FormattedMessage id="projectSettings.board.title" />
          </h2>
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="projectSettings.board.body" />
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="board-name" className="text-xs">
            <FormattedMessage id="projectSettings.board.name" />
          </Label>
          <Input
            id="board-name"
            defaultValue={board.project.name}
            className="h-8 max-w-sm"
            onBlur={async (event) => {
              const input = event.currentTarget;
              const name = input.value.trim();
              // A board must have a name, and the service says so too. Putting
              // the old one back beats leaving the field showing something
              // nobody stored.
              if (!name || name === board.project.name) {
                input.value = board.project.name;
                return;
              }
              const ok = await call(
                `/api/projects/${projectId}`,
                { method: "PATCH", body: JSON.stringify({ name }) },
                intl.formatMessage({ id: "projectSettings.board.renameFailed" }),
              );
              if (!ok) input.value = board.project.name;
            }}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="board-description" className="text-xs">
            <FormattedMessage id="projectSettings.board.description" />
          </Label>
          <Textarea
            id="board-description"
            rows={2}
            defaultValue={board.project.description ?? ""}
            placeholder={intl.formatMessage({ id: "projectSettings.board.descriptionPlaceholder" })}
            className="max-w-sm"
            onBlur={async (event) => {
              const area = event.currentTarget;
              const next = area.value.trim();
              if (next === (board.project.description ?? "")) return;
              // `null` clears it: the service distinguishes an absent key from a
              // null one, so emptying the box has to say so explicitly.
              const ok = await call(
                `/api/projects/${projectId}`,
                { method: "PATCH", body: JSON.stringify({ description: next === "" ? null : next }) },
                intl.formatMessage({ id: "projectSettings.board.renameFailed" }),
              );
              if (!ok) area.value = board.project.description ?? "";
            }}
          />
        </div>
      </section>

      {/* Columns, what arrives in each by itself, and how each is performing --
          one section rather than three. The status mapping used to be a
          separate block asking each status to pick a column, and a "Movement"
          block below reprinted the very counts the column list already showed.
          Asked from the column's side it is one question: what lands here, and
          what happens to it. */}
      <section className="space-y-3">
        <div>
          <h2 className="font-medium">
            <FormattedMessage id="projectSettings.columns" />
          </h2>
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="projectSettings.automatic.body" />
          </p>
        </div>

        <ul className="space-y-2">
          {columns.map((stage) => {
            const metric = funnel.board.find((m) => m.stage_id === stage.id);
            const absorbs = board.lifecycle_statuses.filter(
              (status) => mappedTo(status) === stage.id,
            );
            const addable = board.lifecycle_statuses.filter(
              (status) => mappedTo(status) !== stage.id,
            );

            return (
              <li key={stage.id} className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    defaultValue={stage.name}
                    className="h-8 max-w-xs"
                    onBlur={(event) => {
                      const name = event.target.value.trim();
                      if (name && name !== stage.name) {
                        call(
                          `/api/projects/${projectId}/stages/${stage.id}`,
                          { method: "PATCH", body: JSON.stringify({ name }) },
                          intl.formatMessage({ id: "projectSettings.renameFailed" }),
                        );
                      }
                    }}
                  />
                  <Badge variant={stage.kind === "system" ? "secondary" : "outline"}>
                    <FormattedMessage id={STAGE_KIND[stage.kind]} />
                  </Badge>
                  <span className="text-muted-foreground ml-auto text-xs">
                    <FormattedMessage
                      id="projectSettings.metric.now"
                      values={{ count: metric?.current ?? 0 }}
                    />
                    {" · "}
                    <FormattedMessage
                      id="projectSettings.metric.ever"
                      values={{ count: metric?.ever_entered ?? 0 }}
                    />
                    {" · "}
                    {metric == null || metric.median_dwell_seconds === null
                      ? intl.formatMessage({ id: "projectSettings.metric.noVisits" })
                      : intl.formatMessage(
                          { id: "projectSettings.metric.median" },
                          {
                            duration: formatDuration(intl, metric.median_dwell_seconds),
                            count: metric.closed_visits,
                          },
                        )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-muted-foreground mr-1 text-xs">
                    <FormattedMessage id="projectSettings.arrivesHere" />
                  </span>

                  {absorbs.length === 0 ? (
                    <span className="text-muted-foreground text-xs italic">
                      <FormattedMessage id="projectSettings.byHandOnly" />
                    </span>
                  ) : (
                    absorbs.map((status) => (
                      <button
                        key={status}
                        type="button"
                        disabled={busy}
                        onClick={() => remap(status, null)}
                        title={intl.formatMessage({ id: "projectSettings.stopAbsorbing" })}
                        className="bg-secondary text-secondary-foreground hover:bg-muted flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors"
                      >
                        <FormattedMessage id={LIFECYCLE[status]} />
                        <X className="size-3" />
                      </button>
                    ))
                  )}

                  {addable.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        disabled={busy}
                        aria-label={intl.formatMessage({ id: "projectSettings.absorbAnother" })}
                        className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md border border-dashed px-1.5 py-1 transition-colors"
                      >
                        <Plus className="size-3" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-auto min-w-64">
                        {addable.map((status) => {
                          const elsewhere = mappedTo(status);
                          const where = columns.find((s) => s.id === elsewhere);
                          return (
                            <DropdownMenuItem
                              key={status}
                              onClick={() => remap(status, stage.id)}
                            >
                              <span className="flex min-w-0 flex-col">
                                <span className="text-sm">
                                  <FormattedMessage id={LIFECYCLE[status]} />
                                </span>
                                <span className="text-muted-foreground text-xs">
                                  {where ? (
                                    <FormattedMessage
                                      id="projectSettings.currentlyIn"
                                      values={{ column: where.name }}
                                    />
                                  ) : (
                                    <FormattedMessage id={LIFECYCLE_HELP[status]} />
                                  )}
                                </span>
                              </span>
                            </DropdownMenuItem>
                          );
                        })}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>

        {/* Without this a hidden status is invisible rather than off, and the
            only clue would be cards appearing in the board's tray. */}
        {hidden.length > 0 ? (
          <p className="text-muted-foreground text-xs">
            <FormattedMessage
              id="projectSettings.hiddenStatuses"
              values={{
                statuses: hidden
                  .map((status) => intl.formatMessage({ id: LIFECYCLE[status] }))
                  .join(", "),
              }}
            />
          </p>
        ) : null}

        <NewColumn
          disabled={busy}
          onCreate={(name) =>
            call(
              `/api/projects/${projectId}/stages`,
              { method: "POST", body: JSON.stringify({ name }) },
              intl.formatMessage({ id: "projectSettings.addColumnFailed" }),
            )
          }
        />
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-medium">
            <FormattedMessage id="projectSettings.tags.title" />
          </h2>
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="projectSettings.tags.body" />
          </p>
        </div>

        {board.labels.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="projectSettings.tags.empty" />
          </p>
        ) : (
          <ul className="space-y-2">
            {board.labels.map((label) => {
              const used = board.cards.filter((card) =>
                card.label_ids.includes(label.id),
              ).length;

              return (
                <li key={label.id} className="flex items-center gap-2 rounded-md border p-2">
                  <ColorPicker
                    value={label.color}
                    disabled={busy}
                    onPick={(color) =>
                      call(
                        `/api/projects/${projectId}/labels/${label.id}`,
                        { method: "PATCH", body: JSON.stringify({ color }) },
                        intl.formatMessage({ id: "projectSettings.tags.updateFailed" }),
                      )
                    }
                  />
                  <Input
                    defaultValue={label.name}
                    className="h-8 max-w-xs"
                    onBlur={async (event) => {
                      const input = event.currentTarget;
                      const name = input.value.trim();
                      if (!name || name === label.name) {
                        input.value = label.name;
                        return;
                      }
                      // Tag names are unique per board, case-insensitively, so
                      // unlike a column rename this really can be refused. Put
                      // the old name back rather than leaving the field showing
                      // something the service does not have.
                      const ok = await call(
                        `/api/projects/${projectId}/labels/${label.id}`,
                        { method: "PATCH", body: JSON.stringify({ name }) },
                        intl.formatMessage({ id: "projectSettings.tags.updateFailed" }),
                      );
                      if (!ok) input.value = label.name;
                    }}
                  />
                  <span className="text-muted-foreground ml-auto text-xs">
                    <FormattedMessage
                      id="projectSettings.tags.usage"
                      values={{ count: used }}
                    />
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={intl.formatMessage({ id: "projectSettings.tags.delete" })}
                    onClick={() => deleteTag(label.id, label.name)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <NewTag
          disabled={busy}
          onCreate={(name, color) =>
            call(
              `/api/projects/${projectId}/labels`,
              { method: "POST", body: JSON.stringify({ name, color }) },
              intl.formatMessage({ id: "projectSettings.tags.addFailed" }),
            )
          }
        />
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-medium">
            <FormattedMessage id="projectSettings.forms.title" />
          </h2>
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="projectSettings.forms.body" />
          </p>
        </div>

        {board.forms.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="common.none" />
          </p>
        ) : (
          <ul className="space-y-2">
            {board.forms.map((form) => (
              <li key={form.id} className="flex items-center gap-2 rounded-md border p-2">
                <span className="truncate text-sm">{form.title}</span>
                <span className="text-muted-foreground text-xs">
                  <FormattedMessage id="projectSettings.forms.cards" values={{ count: form.cards }} />
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  disabled={busy}
                  onClick={() => detach(form.id, form.title)}
                >
                  <Unlink className="size-3.5" />
                  <FormattedMessage id="projectSettings.detach" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {attachable.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {attachable.map((form) => (
              <Button
                key={form.id}
                // A form's title can be a sentence, and the button cannot wrap.
                // Without a ceiling it pushes the whole page sideways on a phone.
                className="max-w-full"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  call(
                    `/api/projects/${projectId}/forms`,
                    { method: "POST", body: JSON.stringify({ form_id: form.id }) },
                    intl.formatMessage({ id: "projectSettings.attachFailed" }),
                  )
                }
              >
                <Plus className="size-3.5" />
                <span className="min-w-0 truncate">{form.title}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** The palette, as swatches. The colour is a token rather than a hex value, so
 *  this offers exactly what the database's CHECK will accept. */
function ColorPicker({
  value,
  disabled,
  onPick,
}: {
  value: LabelColor;
  disabled?: boolean;
  onPick: (color: LabelColor) => void;
}) {
  const intl = useIntl();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={intl.formatMessage({ id: "projectSettings.tags.colour" })}
        className="focus-visible:ring-ring/50 rounded-full p-0.5 focus-visible:ring-2 focus-visible:outline-none"
      >
        <span
          className={cn(
            "block size-4 rounded-full ring-1 ring-black/10",
            SWATCH_CLASS[value] ?? SWATCH_CLASS.gray,
          )}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-0">
        <div className="grid grid-cols-5 gap-1 p-1">
          {LABEL_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => onPick(color)}
              className={cn(
                "size-5 rounded-full ring-1 ring-black/10 transition-transform hover:scale-110",
                SWATCH_CLASS[color],
                color === value && "ring-foreground ring-2",
              )}
            />
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NewTag({
  disabled,
  onCreate,
}: {
  disabled: boolean;
  onCreate: (name: string, color: LabelColor) => Promise<boolean>;
}) {
  const intl = useIntl();
  const [name, setName] = useState("");
  const [color, setColor] = useState<LabelColor>("gray");

  async function submit() {
    if (name.trim() === "") return;
    if (await onCreate(name.trim(), color)) {
      setName("");
      setColor("gray");
    }
  }

  return (
    <div className="flex items-end gap-2">
      <div className="space-y-1">
        <Label htmlFor="new-tag" className="text-xs">
          <FormattedMessage id="projectSettings.tags.add" />
        </Label>
        <div className="flex items-center gap-2">
          <ColorPicker value={color} disabled={disabled} onPick={setColor} />
          <Input
            id="new-tag"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              // The tag list is not inside a <form>, so Enter would otherwise
              // do nothing at all in a field that plainly wants it.
              if (event.key === "Enter") {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={intl.formatMessage({ id: "projectSettings.tags.placeholder" })}
            className="h-8 w-48"
          />
        </div>
      </div>
      <Button size="sm" disabled={disabled || name.trim() === ""} onClick={submit}>
        <Plus className="size-3.5" />
        <FormattedMessage id="common.add" />
      </Button>
    </div>
  );
}

function NewColumn({
  disabled,
  onCreate,
}: {
  disabled: boolean;
  onCreate: (name: string) => Promise<boolean>;
}) {
  const intl = useIntl();
  const [name, setName] = useState("");

  return (
    <div className="flex items-end gap-2">
      <div className="space-y-1">
        <Label htmlFor="new-column" className="text-xs">
          <FormattedMessage id="projectSettings.addColumn" />
        </Label>
        <Input
          id="new-column"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={intl.formatMessage({ id: "projectSettings.columnPlaceholder" })}
          className="h-8 w-48"
        />
      </div>
      <Button
        size="sm"
        disabled={disabled || name.trim() === ""}
        onClick={async () => {
          if (await onCreate(name.trim())) setName("");
        }}
      >
        <Plus className="size-3.5" />
        <FormattedMessage id="common.add" />
      </Button>
    </div>
  );
}
