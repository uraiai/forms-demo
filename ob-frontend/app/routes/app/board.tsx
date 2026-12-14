// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useRevalidator, useSearchParams } from "react-router";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowLeft,
  ChevronUp,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Plus,
  Search as SearchIcon,
  Settings2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { BoardCardView } from "~/components/board/card";
import { CardPanel } from "~/components/board/card-panel";
import { LabelChip, SWATCH_CLASS, stageColor } from "~/components/board/label-chip";
import { MatchProvider } from "~/components/board/matches";
import { ResponsesNote } from "~/components/search/passages";
import { AppHeaderBar } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { apiFetch as clientApiFetch, ApiError } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import * as board from "~/lib/board-edit";
import { bySubmission, clientSearch, searchable } from "~/lib/search";
import { serverSearch } from "~/lib/search.server";
import { cn } from "~/lib/utils";
import type { Board, BoardCard, ResponseMatch, Stage } from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import type { Route } from "./+types/board";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  // A project's name is the member's own words, so it is used verbatim.
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    { title: loaderData?.project.name ?? intl.formatMessage({ id: "board.metaFallback" }) },
  ];
}

/** The form filter, ignored unless it looks like an id. */
function query(url: string): string {
  const formId = new URL(url).searchParams.get("form");
  return formId && /^[0-9a-f-]{36}$/i.test(formId) ? `?form_id=${formId}` : "";
}

/** The term, or null when there is nothing worth sending to the service. */
function term(url: string): string | null {
  const q = new URL(url).searchParams.get("q");
  return searchable(q) ? q.trim() : null;
}

/**
 * The board, and -- when somebody is searching -- what the forms feeding it
 * contain.
 *
 * `project_id` is the service's own scope, not a filter assembled here: it
 * resolves the project inside the caller's organization, searches the union of
 * exactly that board's forms, and drops any hit belonging to a form outside it.
 * A board with no forms attached searches nothing rather than the tenant.
 */
export async function loader(args: Route.LoaderArgs) {
  const q = term(args.request.url);
  const [board, search] = await Promise.all([
    serverApiFetch<Board>(
      args,
      `/api/projects/${args.params.projectId}${query(args.request.url)}`,
    ),
    q === null
      ? null
      : serverSearch(args, {
          query: q,
          scope: "responses",
          project_id: args.params.projectId,
          limit: 100,
        }),
  ]);
  return { ...board, search };
}

export async function clientLoader({ params, request }: Route.ClientLoaderArgs) {
  const q = term(request.url);
  const [board, search] = await Promise.all([
    clientApiFetch<Board>(`/api/projects/${params.projectId}${query(request.url)}`),
    q === null
      ? null
      : clientSearch({
          query: q,
          scope: "responses",
          project_id: params.projectId,
          limit: 100,
        }),
  ]);
  return { ...board, search };
}
clientLoader.hydrate = false as const;

/** Cards carrying `tagId`, or all of them when no tag is being filtered on. */
function byTag(cards: BoardCard[], tagId: string | null): BoardCard[] {
  return tagId ? cards.filter((card) => card.label_ids.includes(tagId)) : cards;
}

/**
 * Cards whose response matched, or all of them when nobody is searching.
 *
 * A card is an invitation, created when somebody is invited rather than when
 * they submit -- so a card with no submission has no content to search and
 * never matches. That is the shape of the feature rather than a gap in it: this
 * searches what people wrote, not who was asked.
 */
function byQuery(
  cards: BoardCard[],
  matches: Map<string, ResponseMatch[]> | null,
): BoardCard[] {
  if (!matches) return cards;
  return cards.filter((card) => card.submission_id && matches.has(card.submission_id));
}

/**
 * The two filters, composed in the one place the board applies them.
 *
 * This list is what a drag computes its neighbours from, so a filter applied
 * anywhere else would move a card against cards that are not on screen.
 */
function visible(
  cards: BoardCard[],
  tagId: string | null,
  matches: Map<string, ResponseMatch[]> | null,
): BoardCard[] {
  return byTag(byQuery(cards, matches), tagId);
}

/** The columns, in order. Archived stages are still named by the card panel. */
function liveStages(stages: Stage[]): Stage[] {
  return stages.filter((stage) => stage.archived_at === null);
}

/**
 * Which lanes this browser has folded away, per board.
 *
 * Deliberately local: it is a view preference, not a property of the board, so
 * folding a lane must not fold it for everybody else looking at the same
 * project. Every access is guarded — a private window, cleared site data or a
 * browser set to block storage all throw here, and a lane that will not stay
 * folded is worth much less than a board that renders.
 */
const collapsedKey = (projectId: string) => `ob:board:${projectId}:collapsed`;

function readCollapsed(projectId: string): string[] {
  try {
    const raw = window.localStorage.getItem(collapsedKey(projectId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeCollapsed(projectId: string, ids: string[]) {
  try {
    if (ids.length === 0) window.localStorage.removeItem(collapsedKey(projectId));
    else window.localStorage.setItem(collapsedKey(projectId), JSON.stringify(ids));
  } catch {
    // Nothing to do and nothing worth saying: the lanes still fold, they just
    // will not still be folded next time.
  }
}

/**
 * Where the tray sits, as the id of the column it comes before — or `null` for
 * last.
 *
 * Local for a reason the fold state does not share: the tray has no
 * `project_stages` row, so there is no position column to write it to and
 * nothing the service could store. An anchor rather than an index, because an
 * index means something different the moment a column is added or archived.
 */
const trayKey = (projectId: string) => `ob:board:${projectId}:tray`;

function readTrayBefore(projectId: string): string | null {
  try {
    return window.localStorage.getItem(trayKey(projectId));
  } catch {
    return null;
  }
}

function writeTrayBefore(projectId: string, before: string | null) {
  try {
    if (before === null) window.localStorage.removeItem(trayKey(projectId));
    else window.localStorage.setItem(trayKey(projectId), before);
  } catch {
    // As above.
  }
}

/**
 * Every lane left to right, by id, with the tray at its anchor.
 *
 * An anchor that names a column which no longer exists falls through to last,
 * which is also where a board that has never moved the tray puts it.
 */
function laneOrder(columns: Stage[], trayBefore: string | null, withTray: boolean): string[] {
  const ids = columns.map((stage) => stage.id);
  if (!withTray) return ids;

  const at = trayBefore ? ids.indexOf(trayBefore) : -1;
  const index = at < 0 ? ids.length : at;
  return [...ids.slice(0, index), board.TRAY, ...ids.slice(index)];
}

/** Moves `id` to where `over` currently sits, over a list of lane ids. */
function reorderIds(order: string[], id: string, over: string): string[] {
  const from = order.indexOf(id);
  const to = order.indexOf(over);
  if (from < 0 || to < 0 || from === to) return order;

  const next = [...order];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}

/**
 * The name renames in place, so it is this component's state and cannot be
 * handed up through `handle.header`. The board draws the app bar itself, the
 * way the builder does. See `components/page-header.tsx`.
 */
export const handle = { ownHeader: true };

export default function BoardRoute({ loaderData, params }: Route.ComponentProps) {
  const { project, stages, labels, forms } = loaderData;
  const intl = useIntl();
  const revalidator = useRevalidator();
  const [searchParams, setSearchParams] = useSearchParams();
  const manageHref = `/app/projects/${params.projectId}/settings`;

  // The form filter is served: `?form=` reaches the loader, which returns only
  // that form's cards. The tag filter is applied here instead -- the whole board
  // is already in the payload and the service has no tag filter -- but it is
  // applied to the *same* list, before anything else sees it, so a drag computes
  // its neighbours from what is on screen either way.
  const tagId = searchParams.get("tag");

  // The query filter is served *and* applied: the service decides which
  // responses matched, and the board narrows to the cards that own them. One
  // person can contribute several documents, so the hits are grouped by
  // submission before anything counts them.
  const matches = loaderData.search
    ? bySubmission(loaderData.search.responses.results)
    : null;

  // The board is held locally so a drag can land immediately. Everything else
  // in this app relies on React Router revalidating after an action, which is
  // far too slow to keep a card under the pointer.
  const [cards, setCards] = useState<BoardCard[]>(() =>
    visible(loaderData.cards, tagId, matches),
  );
  const [dragging, setDragging] = useState<BoardCard | null>(null);
  // The board as it stood before the current drag began. `cards` is no use for
  // this: onDragOver has already moved the card across columns by the time the
  // drop is persisted, so reverting to it would revert to the failed state.
  const [beforeDrag, setBeforeDrag] = useState<BoardCard[] | null>(null);
  // `matches` is rebuilt every render from loader data, so the effect tracks the
  // search it came from rather than the Map's identity.
  useEffect(
    () => setCards(visible(loaderData.cards, tagId, matches)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loaderData.cards, loaderData.search, tagId],
  );

  // The column order is held locally for the same reason the cards are: a
  // dragged column has to move under the pointer. Archived stages stay out of
  // it -- they are not columns -- but the full list still goes to the card
  // panel, which has to name the column a card was in even after it was retired.
  const [columns, setColumns] = useState<Stage[]>(() => liveStages(loaderData.stages));
  const [draggingColumn, setDraggingColumn] = useState<{ id: string; name: string } | null>(null);
  const [beforeColumnDrag, setBeforeColumnDrag] = useState<
    { columns: Stage[]; trayBefore: string | null } | null
  >(null);
  useEffect(() => setColumns(liveStages(loaderData.stages)), [loaderData.stages]);

  // The tray drags like any other lane, but its place is a browser preference
  // rather than a row: there is no stage to give a position to.
  const [trayBefore, setTrayBefore] = useState<string | null>(null);

  const [renamingBoard, setRenamingBoard] = useState(false);

  // Read after mount rather than in the initializer: this route server-renders,
  // and localStorage does not exist there, so seeding state from it would make
  // the first client render disagree with the HTML it is hydrating. `restored`
  // is what stops the very first write from saving the empty list back over
  // whatever was stored.
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    setCollapsed(readCollapsed(params.projectId));
    setTrayBefore(readTrayBefore(params.projectId));
    setRestored(true);
  }, [params.projectId]);
  useEffect(() => {
    if (restored) writeCollapsed(params.projectId, collapsed);
  }, [restored, collapsed, params.projectId]);
  useEffect(() => {
    if (restored) writeTrayBefore(params.projectId, trayBefore);
  }, [restored, trayBefore, params.projectId]);

  function foldLane(stageId: string) {
    setCollapsed((current) =>
      current.includes(stageId) ? current : [...current, stageId],
    );
  }

  function unfoldLane(stageId: string) {
    setCollapsed((current) => current.filter((id) => id !== stageId));
  }

  /**
   * Column and board edits go through the loader rather than local state.
   *
   * Unlike a card drag, none of these can be predicted here: creating a column
   * assigns a position, and archiving one moves its cards *and* re-places every
   * auto-tracked card on the board against a mapping that just lost an entry.
   * Revalidating is both simpler and the only correct option -- and a rename
   * has nothing to gain from being optimistic.
   */
  async function boardEdit(path: string, init: RequestInit, failure: string) {
    try {
      await clientApiFetch(path, init);
      revalidator.revalidate();
      return true;
    } catch (error) {
      const message =
        error instanceof ApiError ? (error.issues?.[0]?.message ?? failure) : failure;
      toast.error(message);
      return false;
    }
  }

  function renameProject(name: string) {
    boardEdit(
      `/api/projects/${params.projectId}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      intl.formatMessage({ id: "projectSettings.board.renameFailed" }),
    );
  }

  function renameColumn(stageId: string, name: string) {
    boardEdit(
      `/api/projects/${params.projectId}/stages/${stageId}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      intl.formatMessage({ id: "projectSettings.renameFailed" }),
    );
  }

  function archiveColumn(
    stage: { id: string; name: string; kind: string },
    moveTo: Stage,
  ) {
    const held = cards.filter((card) => card.stage_id === stage.id).length;
    // Archiving a system column also deletes the statuses it absorbed, and the
    // resync that follows sends those auto-tracked cards to the tray rather than
    // to the column just chosen. Saying so beats letting people discover it.
    const confirmed = window.confirm(
      intl.formatMessage(
        { id: stage.kind === "system" ? "board.deleteAutoConfirm" : "board.deleteConfirm" },
        { name: stage.name, target: moveTo.name, count: held },
      ),
    );
    if (!confirmed) return;

    boardEdit(
      `/api/projects/${params.projectId}/stages/${stage.id}/archive`,
      { method: "POST", body: JSON.stringify({ move_cards_to: moveTo.id }) },
      intl.formatMessage({ id: "board.deleteColumnFailed" }),
    );
  }

  /** Applies a tag change, and drops the card if that took it out of the filter. */
  async function toggleLabel(cardId: string, labelIds: string[]) {
    try {
      const { card } = await clientApiFetch<{ card: BoardCard }>(
        `/api/projects/${params.projectId}/cards/${cardId}`,
        { method: "PATCH", body: JSON.stringify({ label_ids: labelIds }) },
      );
      setCards((current) =>
        byTag(current.map((c) => (c.id === card.id ? card : c)), tagId),
      );
    } catch {
      toast.error(intl.formatMessage({ id: "card.patchFailed" }));
    }
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const tray = board.inColumn(cards, board.TRAY);
  const openCardId = searchParams.get("card");

  // A folded lane leaves the board entirely: it is not rendered as a column,
  // not a drop target and not draggable. Its cards are still in `cards` -- only
  // the column is hidden -- so the chip can say how many are in there.
  const folded = columns.filter((stage) => collapsed.includes(stage.id));

  // Every lane in one ordered list, tray included, because every lane is
  // draggable. A folded one keeps its slot as a strip but is not sortable, so
  // it is in `lanes` and out of `sortableLanes`.
  const lanes = laneOrder(columns, trayBefore, tray.length > 0);
  const sortableLanes = lanes.filter((id) => !collapsed.includes(id));

  /** Splits a dragged lane order back into the two things that store it. */
  function applyLaneOrder(order: string[]) {
    const byId = new Map(columns.map((stage) => [stage.id, stage]));
    setColumns(order.flatMap((id) => byId.get(id) ?? []));

    const at = order.indexOf(board.TRAY);
    if (at >= 0) setTrayBefore(order[at + 1] ?? null);
  }

  // Opening a card edits the `card` param and nothing else. Writing a whole
  // object here, as this used to, would drop `form` and `tag` -- so clicking a
  // card on a filtered board would silently widen it back out.
  function setCardParam(id: string | null) {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("card", id);
        else next.delete("card");
        return next;
      },
      { preventScrollReset: true },
    );
  }

  function columnFor(overId: string): string | null {
    if (columns.some((stage) => stage.id === overId) || overId === board.TRAY) {
      return overId;
    }
    const over = cards.find((card) => card.id === overId);
    return over ? board.columnOf(over) : null;
  }

  /**
   * One `DndContext` moves both cards and columns, so every handler asks what is
   * being dragged before doing anything. `kind` is set on each sortable's
   * `data`, which is also what keeps the two from colliding: a dragged column
   * only ever sees other columns as drop targets.
   */
  function kindOf(active: { data: { current?: Record<string, unknown> } }): string {
    return String(active.data.current?.kind ?? "card");
  }

  const collisionDetection: CollisionDetection = (args) => {
    if (kindOf(args.active) !== "column") {
      // Pointer first, corners only as a fallback.
      //
      // `closestCorners` alone cannot aim at an empty column any more. It sums
      // the distance of all four corners, which punishes a tall rect hard, and
      // a column is now a full-height <section> -- it has to be, because that
      // same node is the column's own draggable. So a 38px card always beat the
      // 840px column it was being dragged into, and the nearest card was the
      // dragged one itself: the drop became a no-op.
      //
      // The pointer has no such bias, and it is what the person is actually
      // aiming with. The fallback still matters: `pointerWithin` returns
      // nothing for the keyboard sensor, which has no pointer at all.
      const pointer = pointerWithin(args);
      return pointer.length > 0 ? pointer : closestCorners(args);
    }
    // Columns are a horizontal list, so centres beat corners -- and the cards
    // and the tray are removed from the running entirely, or a wide column
    // would keep losing to a card sitting under the pointer.
    return closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter(
        (container) => container.data.current?.kind === "column",
      ),
    });
  };

  function onDragStart(event: DragStartEvent) {
    if (kindOf(event.active) === "column") {
      const id = String(event.active.id);
      const stage = columns.find((column) => column.id === id);
      setDraggingColumn({
        id,
        name: stage ? stage.name : intl.formatMessage({ id: "board.tray.title" }),
      });
      setBeforeColumnDrag({ columns, trayBefore });
      return;
    }
    setDragging(cards.find((card) => card.id === String(event.active.id)) ?? null);
    setBeforeDrag(cards);
  }

  // Cross-column movement happens here rather than in onDragEnd so the card
  // visibly lands in its new column while the pointer is still down — the same
  // reasoning as the form builder's section-to-section drag. Columns shuffle
  // here for the same reason.
  function onDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over) return;

    if (kindOf(active) === "column") {
      applyLaneOrder(reorderIds(lanes, String(active.id), String(over.id)));
      return;
    }

    const activeId = String(active.id);
    const target = columnFor(String(over.id));
    if (!target) return;

    const moving = cards.find((card) => card.id === activeId);
    if (!moving || board.columnOf(moving) === target) return;

    const column = board.inColumn(cards, target);
    const index = column.findIndex((card) => card.id === String(over.id));
    setCards((current) =>
      board.moveCardTo(current, activeId, target, index < 0 ? column.length : index),
    );
  }

  /** Persists the order onDragOver has already put on screen. */
  async function dropColumn() {
    const previous = beforeColumnDrag;
    setBeforeColumnDrag(null);
    if (!previous) return;

    // The tray's place is already saved by its own effect -- it is a browser
    // preference, and the service has nothing to store it in. So a drag that
    // only moved the tray is finished here, with no request at all.
    const order = columns.map((stage) => stage.id);
    const before = previous.columns;
    if (order.length === before.length && order.every((id, i) => before[i].id === id)) {
      return;
    }

    try {
      // The whole arrangement, not one column's index: the service refuses a
      // list that does not name exactly the board's live columns, which is what
      // makes a drag against a stale board a 409 rather than a silent shuffle.
      const { stages: updated } = await clientApiFetch<{ stages: Stage[] }>(
        `/api/projects/${params.projectId}/stage-order`,
        { method: "PUT", body: JSON.stringify({ stages: order }) },
      );
      setColumns(liveStages(updated));
    } catch (error) {
      setColumns(previous.columns);
      setTrayBefore(previous.trayBefore);
      const stale =
        error instanceof ApiError && error.code === "stale_board";
      toast.error(
        intl.formatMessage({ id: stale ? "board.orderStale" : "board.orderFailed" }),
      );
    }
  }

  async function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;

    if (kindOf(active) === "column") {
      setDraggingColumn(null);
      await dropColumn();
      return;
    }

    setDragging(null);
    if (!over) return;

    const activeId = String(active.id);
    const target = columnFor(String(over.id));
    if (!target) return;

    const column = board.inColumn(cards, target);
    const overIndex = column.findIndex((card) => card.id === String(over.id));
    const next = board.moveCardTo(
      cards,
      activeId,
      target,
      overIndex < 0 ? column.length : overIndex,
    );

    // The tray is not a column — it is the absence of one, so there is nothing
    // to drop into. Snap back rather than pretending.
    if (target === board.TRAY) {
      if (beforeDrag) setCards(beforeDrag);
      toast.error(intl.formatMessage({ id: "board.trayDropRefused" }));
      return;
    }

    const previous = beforeDrag ?? cards;
    setCards(next);

    const { before, after } = board.neighboursOf(next, activeId);
    try {
      const { card } = await clientApiFetch<{ card: BoardCard }>(
        `/api/projects/${params.projectId}/cards/${activeId}/move`,
        {
          method: "POST",
          body: JSON.stringify({ stage_id: target, before, after }),
        },
      );
      setCards((current) => current.map((c) => (c.id === card.id ? card : c)));
    } catch (error) {
      // Put it back where it was. A board that silently disagrees with the
      // server is worse than one that visibly refused a move.
      setCards(previous);
      const stale =
        typeof error === "object" && error !== null && "code" in error &&
        (error as { code?: string }).code === "stale_anchor";
      toast.error(
        intl.formatMessage({ id: stale ? "board.moveStale" : "board.moveFailed" }),
      );
    }
  }

  return (
    <MatchProvider matches={matches}>
    <div className="flex h-[calc(100svh-3.5rem)] min-w-0 flex-col">
      <AppHeaderBar>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "board.backToBoards" })}
          nativeButton={false}
          render={<Link to="/app/projects" />}
        >
          <ArrowLeft className="size-4" strokeWidth={1.5} />
        </Button>
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          {/* Click the name to rename it, the same gesture a column takes. */}
          {renamingBoard ? (
            <Input
              autoFocus
              defaultValue={project.name}
              className="h-8 max-w-xs text-base font-semibold"
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.currentTarget.value = project.name;
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event) => {
                const name = event.target.value.trim();
                setRenamingBoard(false);
                if (name && name !== project.name) renameProject(name);
              }}
            />
          ) : (
            <h1
              onClick={() => setRenamingBoard(true)}
              title={intl.formatMessage({ id: "board.renameBoard" })}
              className="font-heading hover:bg-muted -mx-1 min-w-24 cursor-text truncate rounded px-1 text-base font-semibold"
            >
              {project.name}
            </h1>
          )}
          <span className="hidden shrink-0 text-sm text-muted-foreground lg:inline">
            <FormattedMessage
              id="board.summary"
              values={{ cards: cards.length, forms: forms.length }}
            />
          </span>
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-label={intl.formatMessage({ id: "board.settings" })}
            nativeButton={false}
            render={<Link to={`/app/projects/${params.projectId}/settings`} />}
          >
            <Settings2 className="size-4" strokeWidth={1.5} />
            <span className="hidden sm:inline">
              <FormattedMessage id="board.settings" />
            </span>
          </Button>
        </div>
      </AppHeaderBar>

      {/* The filter toolbar, which used to be wedged into the header and wrap
          it onto three rows. It belongs with the board it filters, and
          `shrink-0` keeps it out of the lanes' scroll. */}
      {/* Always drawn now: a board with one form and no tags still has content
          to search, so the old "is there anything to filter by" condition would
          hide the one control that is never irrelevant. */}
      {forms.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-3">
        {forms.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1">
            <Filter params={searchParams} name="form" value={null} active={!searchParams.get("form")}>
              <FormattedMessage id="board.allForms" />
            </Filter>
            {forms.map((form) => (
              <Filter
                key={form.id}
                params={searchParams}
                name="form"
                value={form.id}
                active={searchParams.get("form") === form.id}
              >
                {form.title}
              </Filter>
            ))}
          </div>
        ) : null}

        {labels.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            <Filter params={searchParams} name="tag" value={null} active={!tagId}>
              <FormattedMessage id="board.allTags" />
            </Filter>
            {labels.map((label) => (
              <Filter
                key={label.id}
                params={searchParams}
                name="tag"
                value={label.id}
                active={tagId === label.id}
              >
                <LabelChip label={label} />
              </Filter>
            ))}
          </div>
        ) : null}

        <div className="ms-auto flex items-center gap-3">
          {loaderData.search ? (
            <span className="text-xs text-muted-foreground">
              <FormattedMessage
                id="search.cardMatches"
                values={{ n: cards.length, total: loaderData.cards.length }}
              />
            </span>
          ) : null}
          <BoardSearchBox />
        </div>
        </div>
      ) : null}

      {loaderData.search ? (
        <ResponsesNote
          available={loaderData.search.responses.available}
          searched={loaderData.search.searched}
          results={loaderData.search.responses.results.length}
          className="shrink-0 px-4 pb-3"
        />
      ) : null}

      {forms.length === 0 ? (
        <div className="text-muted-foreground p-6 text-sm">
          <FormattedMessage
            id="board.noForms"
            values={{
              a: (chunks) => (
                <Link className="underline" to={`/app/projects/${params.projectId}/settings`}>
                  {chunks}
                </Link>
              ),
            }}
          />
        </div>
      ) : (
        <>
        {/* Folded lanes live above the board, outside the DndContext -- they are
            not drop targets, so nothing here should register as one. */}
        {folded.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
            <span className="text-muted-foreground text-xs">
              <FormattedMessage id="board.minimized" />
            </span>
            {folded.map((stage) => (
              <FoldedLane
                key={stage.id}
                stage={stage}
                count={board.inColumn(cards, stage.id).length}
                onExpand={unfoldLane}
              />
            ))}
            {folded.length > 1 ? (
              <button
                type="button"
                onClick={() => setCollapsed([])}
                className="text-muted-foreground hover:text-foreground text-xs underline"
              >
                <FormattedMessage id="board.expandAll" />
              </button>
            ) : null}
          </div>
        ) : null}

        <DndContext
          // A fixed id, or dnd-kit generates the aria-describedby ids from a
          // counter that starts fresh on the server and again in the browser,
          // and hydration sees the attributes disagree.
          id="board"
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={() => {
            setDragging(null);
            setDraggingColumn(null);
            if (beforeColumnDrag) {
              setColumns(beforeColumnDrag.columns);
              setTrayBefore(beforeColumnDrag.trayBefore);
            }
            setBeforeColumnDrag(null);
          }}
        >
          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
            {/* Every lane is walked, folded or not, so a folded one still
                occupies its place in the row as a coloured strip. Only the open
                ones are `items`: a strip is neither sortable nor a drop target,
                it just marks where the lane went. */}
            <SortableContext items={sortableLanes} strategy={horizontalListSortingStrategy}>
              {lanes.map((id) => {
                if (id === board.TRAY) {
                  return (
                    <TrayColumn
                      key={id}
                      title={intl.formatMessage({ id: "board.tray.title" })}
                      description={intl.formatMessage({ id: "board.tray.description" })}
                      cards={tray}
                      labels={labels}
                      manageHref={manageHref}
                      onOpen={setCardParam}
                      onToggleLabel={toggleLabel}
                    />
                  );
                }

                const stage = columns.find((column) => column.id === id);
                if (!stage) return null;

                return collapsed.includes(stage.id) ? (
                  <FoldedLaneStrip
                    key={stage.id}
                    stage={stage}
                    count={board.inColumn(cards, stage.id).length}
                    onExpand={unfoldLane}
                  />
                ) : (
                  <SortableColumn
                    key={stage.id}
                    stage={stage}
                    cards={board.inColumn(cards, stage.id)}
                    labels={labels}
                    manageHref={manageHref}
                    // A folded lane is still somewhere cards can be sent, even
                    // though it is not on screen -- deleting a column should not
                    // depend on what this browser happens to have folded away.
                    destinations={columns.filter((other) => other.id !== stage.id)}
                    onOpen={setCardParam}
                    onToggleLabel={toggleLabel}
                    onRename={renameColumn}
                    onArchive={archiveColumn}
                    onMinimize={foldLane}
                  />
                );
              })}
            </SortableContext>

            <AddColumn
              onCreate={(name) =>
                boardEdit(
                  `/api/projects/${params.projectId}/stages`,
                  { method: "POST", body: JSON.stringify({ name }) },
                  intl.formatMessage({ id: "projectSettings.addColumnFailed" }),
                )
              }
            />
          </div>

          <DragOverlay>
            {dragging ? (
              <div className="bg-card rounded-md border px-3 py-2 text-sm shadow-lg">
                {dragging.email}
              </div>
            ) : null}
            {draggingColumn ? (
              <div className="bg-card flex w-72 items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium shadow-lg">
                <GripVertical className="text-muted-foreground size-4" />
                {draggingColumn.name}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
        </>
      )}

      {openCardId ? (
        <CardPanel
          projectId={params.projectId}
          cardId={openCardId}
          stages={stages}
          labels={labels}
          onClose={() => setCardParam(null)}
          onChanged={(card) =>
            setCards((current) =>
              visible(current.map((c) => (c.id === card.id ? card : c)), tagId, matches),
            )
          }
        />
      ) : null}
    </div>
    </MatchProvider>
  );
}

/**
 * The board's search box.
 *
 * It searches the responses of the forms feeding this board and nothing else,
 * and it narrows the board in place rather than listing results somewhere:
 * finding a person is usually the first half of moving their card.
 *
 * Debounced into the URL with `replace`, and -- like every other filter here --
 * it drops `?card=`, so narrowing the board never leaves a panel open over a
 * card the query just hid.
 */
function BoardSearchBox() {
  const intl = useIntl();
  const [params, setParams] = useSearchParams();
  const searched = params.get("q") ?? "";
  const [typed, setTyped] = useState(searched);

  useEffect(() => setTyped(searched), [searched]);

  useEffect(() => {
    if (typed === searched) return;
    const next = new URLSearchParams(params);
    if (searchable(typed)) next.set("q", typed.trim());
    else next.delete("q");
    next.delete("card");

    const timer = setTimeout(() => setParams(next, { replace: true }), 300);
    return () => clearTimeout(timer);
    // `params` is read inside the timer rather than tracked: it changes as a
    // result of this effect, and depending on it would re-arm the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, searched]);

  return (
    <div className="relative w-full sm:w-56">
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
        className="h-8 ps-8"
      />
    </div>
  );
}

/**
 * A filter link that sets one search param and leaves the rest alone.
 *
 * The form and tag filters compose, so neither may drop the other -- which the
 * old `?form=` link did by rebuilding the query from scratch. `card` is dropped
 * deliberately: narrowing the board should not leave a panel open over it,
 * possibly showing a card the filter just hid.
 */
function Filter({
  params,
  name,
  value,
  active,
  children,
}: {
  params: URLSearchParams;
  name: string;
  value: string | null;
  active: boolean;
  children: ReactNode;
}) {
  const next = new URLSearchParams(params);
  if (value) next.set(name, value);
  else next.delete(name);
  next.delete("card");
  const query = next.toString();

  return (
    <Link
      to={query ? `?${query}` : "?"}
      className={cn(
        "rounded-md px-2 py-1 text-xs transition-colors",
        active ? "bg-secondary text-secondary-foreground font-medium" : "text-muted-foreground hover:bg-muted",
      )}
    >
      {children}
    </Link>
  );
}

/**
 * A folded lane, still standing where it stood: a thick coloured line in the
 * row, in the lane's own colour.
 *
 * The chip above says which lane it is; this says *where* it is, which the chip
 * cannot -- the bar is ordered but detached from the board. Not a drop target
 * and not sortable; clicking it is another way to bring the lane back.
 */
function FoldedLaneStrip({
  stage,
  count,
  onExpand,
}: {
  stage: Stage;
  count: number;
  onExpand: (stageId: string) => void;
}) {
  const intl = useIntl();
  const label = intl.formatMessage({ id: "board.expandLane" }, { name: stage.name, count });

  return (
    <button
      type="button"
      onClick={() => onExpand(stage.id)}
      title={label}
      aria-label={label}
      className={cn(
        "focus-visible:ring-ring/50 w-2.5 shrink-0 cursor-pointer rounded-full opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:outline-none",
        SWATCH_CLASS[stageColor(stage.id)] ?? SWATCH_CLASS.gray,
      )}
    />
  );
}

/**
 * A lane that has been folded away, as a chip on the bar above the board.
 *
 * The coloured line is the whole point: a row of otherwise identical chips is
 * hard to scan, and the colour is what makes one of them findable again.
 */
function FoldedLane({
  stage,
  count,
  onExpand,
}: {
  stage: Stage;
  count: number;
  onExpand: (stageId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onExpand(stage.id)}
      className="bg-card hover:bg-accent focus-visible:ring-ring/50 flex items-center gap-2 rounded-md border py-1 pr-2 pl-1.5 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none"
    >
      <span
        aria-hidden
        className={cn(
          "h-4 w-1.5 rounded-full",
          SWATCH_CLASS[stageColor(stage.id)] ?? SWATCH_CLASS.gray,
        )}
      />
      <span className="font-medium">{stage.name}</span>
      <span className="text-muted-foreground tabular-nums">{count}</span>
      <ChevronUp className="text-muted-foreground size-3.5" />
    </button>
  );
}

/** What both kinds of column need; the rest each wrapper supplies itself. */
interface ColumnProps {
  cards: BoardCard[];
  labels: Board["labels"];
  manageHref: string;
  onOpen: (id: string) => void;
  onToggleLabel: (cardId: string, labelIds: string[]) => void;
}

/**
 * A real column: sortable among its siblings, and a drop target for cards.
 *
 * `useSortable` registers both, so the section is the card droppable as well as
 * the draggable — which is why `columnFor` still resolves a hover over anywhere
 * in the column to that column. Dragging is disabled while the title is being
 * edited: the listeners sit on a handle rather than the header precisely so a
 * drag cannot start from the name field, but disabling it too costs nothing and
 * covers the keyboard sensor as well.
 */
function SortableColumn({
  stage,
  destinations,
  onRename,
  onArchive,
  onMinimize,
  ...rest
}: ColumnProps & {
  stage: Stage;
  /** The other live columns, as somewhere for this one's cards to go. */
  destinations: Stage[];
  onRename: (stageId: string, name: string) => void;
  onArchive: (stage: { id: string; name: string; kind: string }, moveTo: Stage) => void;
  onMinimize: (stageId: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: stage.id, data: { kind: "column" }, disabled: renaming });

  return (
    <ColumnBody
      {...rest}
      id={stage.id}
      title={stage.name}
      kind={stage.kind}
      description={stage.description}
      containerRef={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      isDragging={isDragging}
      renaming={renaming}
      setRenaming={setRenaming}
      destinations={destinations}
      onRename={onRename}
      onArchive={onArchive}
      onMinimize={onMinimize}
      handle={
        <button
          type="button"
          ref={setActivatorNodeRef}
          aria-label={stage.name}
          className="text-muted-foreground hover:text-foreground -ml-1 cursor-grab rounded opacity-0 transition-opacity group-hover/col:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
      }
    />
  );
}

/**
 * The tray. Not a column — it is the absence of one — so it is a plain drop
 * target with nothing to rename, delete or reorder.
 */
function TrayColumn({
  title,
  description,
  ...rest
}: ColumnProps & { title: string; description: string }) {
  // Sortable like any other lane, and `kind: "column"` so a column drag can
  // aim at it. It still has nothing to rename, delete or fold -- and a card
  // dropped on it is still refused, because the tray is where the service puts
  // cards, never where a person does.
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: board.TRAY, data: { kind: "column" } });

  return (
    <ColumnBody
      {...rest}
      id={board.TRAY}
      title={title}
      kind="tray"
      description={description}
      containerRef={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      isDragging={isDragging}
      handle={
        <button
          type="button"
          ref={setActivatorNodeRef}
          aria-label={title}
          className="text-muted-foreground hover:text-foreground -ml-1 cursor-grab rounded opacity-0 transition-opacity group-hover/col:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
      }
      // Dashed and unfilled, so it reads as the exception bucket it is rather
      // than as one more lane somebody forgot to order.
      className="border-dashed bg-transparent"
    />
  );
}

function ColumnBody({
  id,
  title,
  kind,
  description,
  cards,
  labels,
  manageHref,
  containerRef,
  className,
  style,
  isDragging,
  handle,
  renaming = false,
  setRenaming,
  destinations,
  onOpen,
  onToggleLabel,
  onRename,
  onArchive,
  onMinimize,
}: ColumnProps & {
  id: string;
  title: string;
  kind: string;
  description: string | null;
  containerRef: (node: HTMLElement | null) => void;
  className?: string;
  style?: CSSProperties;
  isDragging?: boolean;
  handle?: ReactNode;
  renaming?: boolean;
  setRenaming?: (value: boolean) => void;
  destinations?: Stage[];
  onRename?: (stageId: string, name: string) => void;
  onArchive?: (stage: { id: string; name: string; kind: string }, moveTo: Stage) => void;
  onMinimize?: (stageId: string) => void;
}) {
  const intl = useIntl();

  // The tray is not a real column, so it gets no menu: there is nothing to
  // rename and nothing to delete.
  const editable = onRename != null && onArchive != null && destinations != null;

  return (
    <section
      ref={containerRef}
      style={style}
      className={cn(
        "bg-muted/30 flex w-72 shrink-0 flex-col rounded-lg border",
        isDragging && "opacity-40",
        className,
      )}
    >
      <header className="group/col space-y-1 px-3 py-2">
        <div className="flex items-center gap-2">
          {/* A handle rather than the whole header: dnd-kit puts role="button"
              on whatever carries its attributes, and the header holds the name
              field and the actions menu. Same reasoning as the card's tag
              trigger, reached from the other direction. */}
          {!renaming ? handle : null}
          {renaming ? (
            <Input
              autoFocus
              defaultValue={title}
              className="h-7 text-sm"
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                // Escape has to put the old name back before blurring, or the
                // blur handler would save the abandoned edit.
                if (event.key === "Escape") {
                  event.currentTarget.value = title;
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event) => {
                const name = event.target.value.trim();
                setRenaming?.(false);
                if (name && name !== title) onRename?.(id, name);
              }}
            />
          ) : (
            <h2
              className={cn(
                "truncate text-sm font-medium",
                editable && "hover:bg-muted -mx-1 cursor-text rounded px-1",
              )}
              onClick={() => editable && setRenaming?.(true)}
            >
              {title}
            </h2>
          )}
          {!renaming ? (
            <>
              <span className="text-muted-foreground text-xs">{cards.length}</span>
              {kind === "system" ? (
                <Badge
                  variant="secondary"
                  className="text-[10px]"
                  title={intl.formatMessage({ id: "board.autoTitle" })}
                >
                  <FormattedMessage id="board.auto" />
                </Badge>
              ) : null}
              {editable ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={intl.formatMessage({ id: "board.columnMenu" })}
                    className="text-muted-foreground hover:bg-muted hover:text-foreground ml-auto rounded p-0.5 opacity-0 transition-opacity group-hover/col:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto min-w-52">
                    <DropdownMenuItem onClick={() => onMinimize?.(id)}>
                      <ChevronUp className="size-3.5" />
                      <FormattedMessage id="board.minimize" />
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setRenaming?.(true)}>
                      <Pencil className="size-3.5" />
                      <FormattedMessage id="board.renameColumn" />
                    </DropdownMenuItem>

                    {/* A column being retired still holds cards, so the service
                        requires a destination. Choosing it *is* the delete. */}
                    {destinations.length === 0 ? (
                      <DropdownMenuItem disabled>
                        <FormattedMessage id="board.lastColumn" />
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger className="text-destructive">
                          <Trash2 className="size-3.5" />
                          <FormattedMessage id="board.deleteColumn" />
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-auto min-w-56">
                          {/* The label has to sit inside a Group: Base UI's
                              GroupLabel reads its context and throws without
                              one. It also happens to be the correct markup —
                              the caption names this list of destinations. */}
                          <DropdownMenuGroup>
                            <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
                              <FormattedMessage
                                id="board.moveCardsTo"
                                values={{ count: cards.length }}
                              />
                            </DropdownMenuLabel>
                            {destinations.map((target) => (
                              <DropdownMenuItem
                                key={target.id}
                                onClick={() => onArchive?.({ id, name: title, kind }, target)}
                              >
                                {target.name}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuGroup>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </>
          ) : null}
        </div>
        {description ? (
          <p className="text-muted-foreground text-[11px] leading-snug">{description}</p>
        ) : null}
      </header>

      {/* The droppable is the whole <section> above, not this list, so a card
          dropped anywhere over the column — including its header — lands here.
          It has to be, because the same node is now the column's own draggable. */}
      <SortableContext items={cards.map((card) => card.id)} strategy={verticalListSortingStrategy}>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2 empty:h-8">
          {cards.map((card) => (
            <BoardCardView
              key={card.id}
              card={card}
              labels={labels}
              manageHref={manageHref}
              onOpen={onOpen}
              onToggleLabel={onToggleLabel}
            />
          ))}
        </div>
      </SortableContext>
    </section>
  );
}

/**
 * The board's own "add a column", so building the board is done while looking at
 * it rather than on the settings page. A new column is `manual`: nothing arrives
 * in it by itself until somebody points a status at it in settings.
 */
function AddColumn({ onCreate }: { onCreate: (name: string) => Promise<boolean> }) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  async function submit() {
    const trimmed = name.trim();
    if (trimmed === "") return;
    if (await onCreate(trimmed)) {
      // Stay open: adding columns is something people do several times in a row.
      setName("");
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-muted-foreground hover:bg-muted/50 hover:text-foreground flex h-10 w-72 shrink-0 items-center gap-2 rounded-lg border border-dashed px-3 text-sm transition-colors"
      >
        <Plus className="size-4" />
        <FormattedMessage id="board.addColumn" />
      </button>
    );
  }

  return (
    <div className="bg-muted/30 flex w-72 shrink-0 flex-col gap-2 rounded-lg border p-2">
      <Input
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          }
          if (event.key === "Escape") {
            setName("");
            setOpen(false);
          }
        }}
        placeholder={intl.formatMessage({ id: "projectSettings.columnPlaceholder" })}
        className="h-8"
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={name.trim() === ""} onClick={submit}>
          <FormattedMessage id="common.add" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setName("");
            setOpen(false);
          }}
        >
          <FormattedMessage id="common.cancel" />
        </Button>
      </div>
    </div>
  );
}
