// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Lock, MessageSquare, Paperclip, Tag } from "lucide-react";
import { Link } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";

import { LabelChip } from "~/components/board/label-chip";
import { useCardMatches } from "~/components/board/matches";
import { DocumentMatch } from "~/components/search/passages";
import { Badge } from "~/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { formatSince } from "~/i18n/format";
import { LIFECYCLE, PRIORITY } from "~/i18n/labels";
import { toggledLabel } from "~/lib/board-edit";
import { cn } from "~/lib/utils";
import type { BoardCard, Priority, ProjectLabel } from "~/lib/types";

const PRIORITY_CLASS: Record<Priority, string> = {
  none: "",
  low: "text-muted-foreground",
  medium: "text-blue-600 dark:text-blue-400",
  high: "text-orange-600 dark:text-orange-400",
  urgent: "text-red-600 dark:text-red-400",
};


export function BoardCardView({
  card,
  labels,
  manageHref,
  onOpen,
  onToggleLabel,
}: {
  card: BoardCard;
  labels: ProjectLabel[];
  /** Where the tag menu sends somebody with no tags yet, or too few. */
  manageHref: string;
  onOpen: (id: string) => void;
  onToggleLabel: (cardId: string, labelIds: string[]) => void;
}) {
  // The whole card drags: unlike the builder's rows it holds no text inputs, so
  // there is nothing for a drag to swallow and a handle would only be in the way.
  const intl = useIntl();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: card.id, data: { kind: "card" } });

  const mine = labels.filter((label) => card.label_ids.includes(label.id));
  // Empty unless a board search put this card on screen, in which case it says
  // which document matched and quotes the passage that did.
  const matches = useCardMatches(card.submission_id);

  return (
    // The drag ref and the transform sit on this wrapper because that is what
    // dnd-kit measures, but the listeners and attributes stay on the button
    // below. That split is what lets the tag menu exist: dnd-kit puts
    // role="button" on whatever carries its attributes, so the trigger has to be
    // a *sibling* of the card button rather than a child of it -- nesting one
    // interactive element inside another is invalid, and a drag would start from
    // it. The wrapper carries no handlers of its own, so nothing is intercepted.
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="group relative"
    >
      <button
        type="button"
        onClick={() => onOpen(card.id)}
        className={cn(
          "bg-card block w-full cursor-pointer rounded-md border p-3 text-left shadow-xs",
          "focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none",
          isDragging && "opacity-40",
        )}
        {...attributes}
        {...listeners}
      >
        {/* Room for the tag trigger, which floats over the card's top-right. */}
        <p className="truncate pr-6 text-sm font-medium">{card.email}</p>
        <p className="text-muted-foreground truncate text-xs">{card.form_title}</p>

        {matches.map((match) => (
          <DocumentMatch key={match.document.id} match={match} limit={1} className="mt-2" />
        ))}

        {mine.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {mine.map((label) => (
              <LabelChip key={label.id} label={label} />
            ))}
          </div>
        ) : null}

        <div className="text-muted-foreground mt-2 flex items-center gap-2 text-[11px]">
          <Badge variant="outline" className="text-[10px]">
            <FormattedMessage id={LIFECYCLE[card.lifecycle_status]} />
          </Badge>
          {card.priority !== "none" ? (
            <span className={cn("font-medium", PRIORITY_CLASS[card.priority])}>
              <FormattedMessage id={PRIORITY[card.priority]} />
            </span>
          ) : null}
          {card.notes > 0 ? (
            <span className="flex items-center gap-0.5">
              <MessageSquare className="size-3" />
              {card.notes}
            </span>
          ) : null}
          {card.submission_id ? <Paperclip className="size-3" /> : null}
          <span className="ml-auto flex items-center gap-1">
            {/* A pinned card no longer follows the participant, which is worth
                saying on the card rather than only in the panel. */}
            {!card.auto_tracked ? (
              <Lock className="size-3" aria-label={intl.formatMessage({ id: "board.pinnedTitle" })} />
            ) : null}
            {/* `dwell` is relative to now, so the server's string and the
                browser's legitimately differ -- the same case `Timestamp` uses
                `suppressHydrationWarning` for. Without it React treats the whole
                tree as corrupted and re-renders the page on the client. */}
            <time dateTime={card.entered_stage_at} suppressHydrationWarning>
              {formatSince(intl, card.entered_stage_at)}
            </time>
          </span>
        </div>
      </button>

      {/* Hidden until the card is hovered or the trigger itself is focused, so
          a column of cards is not a column of buttons. `focus-within` keeps it
          reachable by keyboard, and it stays visible while its menu is open. */}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={intl.formatMessage({ id: "card.tagCard" })}
          className={cn(
            "text-muted-foreground hover:bg-muted hover:text-foreground absolute top-2 right-2",
            "rounded p-0.5 opacity-0 transition-opacity",
            "group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100",
            "focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none",
          )}
        >
          <Tag className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-48">
          {labels.map((label) => (
            <DropdownMenuCheckboxItem
              key={label.id}
              checked={card.label_ids.includes(label.id)}
              onCheckedChange={() =>
                onToggleLabel(card.id, toggledLabel(card.label_ids, label.id))
              }
            >
              <LabelChip label={label} />
            </DropdownMenuCheckboxItem>
          ))}
          {labels.length > 0 ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem
            render={<Link to={manageHref} />}
            className="text-muted-foreground text-xs"
          >
            <FormattedMessage id="card.manageTags" />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
