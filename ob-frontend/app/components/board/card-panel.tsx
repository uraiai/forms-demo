// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from "react";
import { useOrganization } from "@clerk/react-router";
import { Link } from "react-router";
import { ArrowUpRight, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { FormattedMessage, useIntl } from "react-intl";

import { LABEL_CLASS } from "~/components/board/label-chip";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "~/components/ui/sheet";
import { Textarea } from "~/components/ui/textarea";
import { Timestamp } from "~/components/timestamp";
import { apiFetch } from "~/lib/api";
import { toggledLabel } from "~/lib/board-edit";
import { formatSince } from "~/i18n/format";
import { LIFECYCLE, PRIORITY } from "~/i18n/labels";
import { cn } from "~/lib/utils";
import type {
  BoardCard,
  CardDetail,
  CardNote,
  CardTransition,
  Priority,
  ProjectLabel,
  Stage,
} from "~/lib/types";

const PRIORITIES: Priority[] = ["none", "low", "medium", "high", "urgent"];

/**
 * One card, opened from a `?card=` search parameter so it is linkable without
 * introducing a nested layout route — the same trick the responses table uses
 * for its status filter.
 */
export function CardPanel({
  projectId,
  cardId,
  stages,
  labels,
  onClose,
  onChanged,
}: {
  projectId: string;
  cardId: string;
  stages: Stage[];
  labels: ProjectLabel[];
  onClose: () => void;
  onChanged: (card: BoardCard) => void;
}) {
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const intl = useIntl();
  const names = useMemberNames();

  useEffect(() => {
    let live = true;
    setDetail(null);
    apiFetch<CardDetail>(`/api/projects/${projectId}/cards/${cardId}`)
      .then((data) => live && setDetail(data))
      .catch(() => live && toast.error(intl.formatMessage({ id: "card.openFailed" })));
    return () => {
      live = false;
    };
  }, [projectId, cardId]);

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const { card } = await apiFetch<{ card: BoardCard }>(
        `/api/projects/${projectId}/cards/${cardId}`,
        { method: "PATCH", body: JSON.stringify(body) },
      );
      setDetail((current) => (current ? { ...current, card } : current));
      onChanged(card);
    } catch {
      toast.error(intl.formatMessage({ id: "card.patchFailed" }));
    } finally {
      setBusy(false);
    }
  }

  async function addNote() {
    const body = note.trim();
    if (!body) return;
    setBusy(true);
    try {
      const { note: created } = await apiFetch<{ note: CardNote }>(
        `/api/projects/${projectId}/cards/${cardId}/notes`,
        { method: "POST", body: JSON.stringify({ body }) },
      );
      setNote("");
      setDetail((current) =>
        current
          ? {
              ...current,
              notes: [...current.notes, created],
              card: { ...current.card, notes: current.card.notes + 1 },
            }
          : current,
      );
      if (detail) onChanged({ ...detail.card, notes: detail.card.notes + 1 });
    } catch {
      toast.error(intl.formatMessage({ id: "card.noteFailed" }));
    } finally {
      setBusy(false);
    }
  }

  async function removeNote(noteId: string) {
    try {
      await apiFetch(`/api/projects/${projectId}/cards/${cardId}/notes/${noteId}`, {
        method: "DELETE",
      });
      setDetail((current) =>
        current
          ? {
              ...current,
              notes: current.notes.filter((n) => n.id !== noteId),
              card: { ...current.card, notes: current.card.notes - 1 },
            }
          : current,
      );
    } catch {
      toast.error(intl.formatMessage({ id: "card.noteDeleteFailed" }));
    }
  }

  // A stage's own name is user-authored and never translated; only the two
  // sentinels around it are.
  const stageName = (id: string | null) =>
    id === null
      ? intl.formatMessage({ id: "card.offBoard" })
      : (stages.find((s) => s.id === id)?.name ??
        intl.formatMessage({ id: "card.removedColumn" }));

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        {detail === null ? (
          <div className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
            <Loader2 className="size-4 animate-spin" /> <FormattedMessage id="common.loading" />
          </div>
        ) : (
          <>
            <SheetHeader>
              <SheetTitle className="truncate">{detail.card.email}</SheetTitle>
              <SheetDescription suppressHydrationWarning>
                <FormattedMessage
                  id="card.where"
                  values={{
                    form: detail.card.form_title,
                    stage: stageName(detail.card.stage_id),
                    dwell: formatSince(intl, detail.card.entered_stage_at),
                  }}
                />
              </SheetDescription>
            </SheetHeader>

            <div className="space-y-6 px-4 pb-6">
              <section className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  <FormattedMessage id={LIFECYCLE[detail.card.lifecycle_status]} />
                </Badge>
                {detail.card.auto_tracked ? (
                  <Badge variant="secondary">
                    <FormattedMessage id="card.trackedAutomatically" />
                  </Badge>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => patch({ auto_tracked: true })}
                  >
                    <RotateCcw className="size-3.5" />
                    <FormattedMessage id="card.trackAgain" />
                  </Button>
                )}
                {/* The way off the board and into what this person actually
                    wrote. A card is an invitation, so `submission_id` is null
                    until they open the form -- there is no response to link to
                    yet, and a disabled button saying so would only be a second
                    way of writing the `invited` badge already beside it. */}
                {detail.card.submission_id ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ms-auto"
                    nativeButton={false}
                    render={
                      <Link
                        to={`/app/forms/${detail.card.form_id}/responses/${detail.card.submission_id}`}
                      />
                    }
                  >
                    <FormattedMessage id="card.viewResponse" />
                    <ArrowUpRight className="size-3.5" strokeWidth={1.5} />
                  </Button>
                ) : null}
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <FormattedMessage id="card.priority" />
                </h3>
                <div className="flex flex-wrap gap-1">
                  {PRIORITIES.map((priority) => (
                    <button
                      key={priority}
                      type="button"
                      disabled={busy}
                      onClick={() => patch({ priority })}
                      className={cn(
                        "rounded-md border px-2 py-1 text-xs capitalize transition-colors",
                        detail.card.priority === priority
                          ? "bg-secondary text-secondary-foreground font-medium"
                          : "hover:bg-muted",
                      )}
                    >
                      <FormattedMessage id={PRIORITY[priority]} />
                    </button>
                  ))}
                </div>
              </section>

              {/* Rendered even with an empty catalogue: that is exactly the
                  state a new project is in, and hiding the section there left
                  no route from a card to the place tags are made. */}
              <section className="space-y-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <FormattedMessage id="card.labels" />
                </h3>
                {labels.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    <FormattedMessage id="card.noTags" />
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {labels.map((label) => {
                      const on = detail.card.label_ids.includes(label.id);
                      return (
                        <button
                          key={label.id}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            patch({
                              label_ids: toggledLabel(detail.card.label_ids, label.id),
                            })
                          }
                          aria-pressed={on}
                          className={cn(
                            "rounded-md border px-2 py-1 text-xs transition-colors",
                            // On, the tag wears its own colour -- the panel and
                            // the card face were describing the same tag two
                            // different ways.
                            on
                              ? cn(
                                  "border-transparent font-medium",
                                  LABEL_CLASS[label.color] ?? LABEL_CLASS.gray,
                                )
                              : "text-muted-foreground hover:bg-muted",
                          )}
                        >
                          {label.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <Link
                  to={`/app/projects/${projectId}/settings`}
                  className="text-muted-foreground hover:text-foreground text-xs underline"
                >
                  <FormattedMessage id="card.manageTags" />
                </Link>
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <FormattedMessage id="card.notes" />
                </h3>
                {detail.notes.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    <FormattedMessage id="common.nothingYet" />
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {detail.notes.map((entry) => (
                      <li key={entry.id} className="group rounded-md border p-2">
                        <div className="text-muted-foreground flex items-center gap-2 text-[11px]">
                          <span className="font-medium">{names(entry.author_clerk_user_id)}</span>
                          <Timestamp iso={entry.created_at} format="full" />
                          <button
                            type="button"
                            onClick={() => removeNote(entry.id)}
                            className="ml-auto opacity-0 transition-opacity group-hover:opacity-100"
                            aria-label={intl.formatMessage({ id: "card.deleteNote" })}
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                        <p className="mt-1 text-sm whitespace-pre-wrap">{entry.body}</p>
                      </li>
                    ))}
                  </ul>
                )}
                <Textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder={intl.formatMessage({ id: "card.notePlaceholder" })}
                  rows={3}
                />
                <Button size="sm" disabled={busy || note.trim() === ""} onClick={addNote}>
                  <FormattedMessage id="card.addNote" />
                </Button>
              </section>

              <section className="space-y-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  <FormattedMessage id="card.history" />
                </h3>
                <ol className="space-y-1">
                  {detail.history.map((step) => (
                    <HistoryRow
                      key={step.id}
                      step={step}
                      stageName={stageName}
                      names={names}
                    />
                  ))}
                </ol>
              </section>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function HistoryRow({
  step,
  stageName,
  names,
}: {
  step: CardTransition;
  stageName: (id: string | null) => string;
  names: (id: string) => string;
}) {
  const intl = useIntl();

  return (
    <li className="text-muted-foreground text-xs">
      <Timestamp iso={step.occurred_at} format="full" />
      {" — "}
      {step.from_stage_id === null
        ? intl.formatMessage(
            { id: "card.historyArrived" },
            { stage: stageName(step.to_stage_id) },
          )
        : intl.formatMessage(
            { id: "card.historyMoved" },
            { from: stageName(step.from_stage_id), to: stageName(step.to_stage_id) },
          )}
      {" · "}
      {/* A null actor is the service, which is what the automatic columns do. */}
      <span className="font-medium">
        {step.moved_by_clerk_user_id
          ? names(step.moved_by_clerk_user_id)
          : intl.formatMessage({ id: "card.bySystem" })}
      </span>
    </li>
  );
}

/**
 * Clerk owns users; ob-service stores only opaque ids and has no user table to
 * join. So names are resolved here, against the org's memberships, and fall
 * back to the raw id rather than pretending.
 */
function useMemberNames(): (id: string) => string {
  const { memberships } = useOrganization({ memberships: { infinite: true } });

  return (id: string) => {
    const found = memberships?.data?.find((m) => m.publicUserData?.userId === id);
    if (!found?.publicUserData) return id;
    const { firstName, lastName, identifier } = found.publicUserData;
    return [firstName, lastName].filter(Boolean).join(" ") || identifier || id;
  };
}
