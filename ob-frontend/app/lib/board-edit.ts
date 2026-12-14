// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure transformations of a board's card list.
 *
 * Kept out of the component, like `schema-edit`, so the ordering rules stay
 * testable and the drag handlers stay about dragging. Nothing here talks to the
 * API: a drag rearranges this array optimistically, and the route separately
 * tells the service which two cards the dropped one now sits between.
 */
import type { BoardCard } from "./types";

/** The tray: cards whose lifecycle status maps to no column. */
export const TRAY = "__tray__";

/** `stage_id` is null for a card off the board; columns key on a string. */
export function columnOf(card: BoardCard): string {
  return card.stage_id ?? TRAY;
}

/** Cards in one column, in the order they should render. */
export function inColumn(cards: BoardCard[], columnId: string): BoardCard[] {
  return cards
    .filter((card) => columnOf(card) === columnId)
    .sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
}

/**
 * Moves `cardId` into `columnId`, landing at `index` within it.
 *
 * Positions are rewritten locally as plain 0..n so the optimistic render is
 * ordered correctly. They are never sent anywhere — the server assigns the real
 * position from the neighbours, because an integer from a browser is a guess at
 * an ordering it may no longer be looking at.
 */
export function moveCardTo(
  cards: BoardCard[],
  cardId: string,
  columnId: string,
  index: number,
): BoardCard[] {
  const moving = cards.find((card) => card.id === cardId);
  if (!moving) return cards;

  const target = inColumn(cards, columnId).filter((card) => card.id !== cardId);
  const at = Math.max(0, Math.min(index, target.length));
  target.splice(at, 0, moving);

  const repositioned = new Map(target.map((card, i) => [card.id, i]));

  return cards.map((card) => {
    if (card.id === cardId) {
      return {
        ...card,
        stage_id: columnId === TRAY ? null : columnId,
        position: repositioned.get(card.id) ?? 0,
        // A move to a different column pins the card. A reorder within one
        // deliberately does not, or tidying the Invited column would quietly
        // unpin the whole cohort from automatic tracking.
        auto_tracked:
          columnOf(moving) === columnId ? card.auto_tracked : false,
      };
    }
    const position = repositioned.get(card.id);
    return position === undefined ? card : { ...card, position };
  });
}

/**
 * The card's tags with `labelId` added or removed.
 *
 * `PATCH /cards/{id}` replaces `label_ids` wholesale, so every place a tag can
 * be applied — the card menu on the board, the detail panel — sends the whole
 * list. Sharing the toggle keeps them from disagreeing about what "off" means:
 * an empty array clears the card's tags, while omitting the field entirely
 * leaves them alone.
 */
export function toggledLabel(labelIds: string[], labelId: string): string[] {
  return labelIds.includes(labelId)
    ? labelIds.filter((id) => id !== labelId)
    : [...labelIds, labelId];
}

/**
 * The cards either side of `cardId` in its column — what the move endpoint
 * takes instead of a position.
 */
export function neighboursOf(
  cards: BoardCard[],
  cardId: string,
): { before: string | null; after: string | null } {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return { before: null, after: null };

  const column = inColumn(cards, columnOf(card));
  const index = column.findIndex((c) => c.id === cardId);

  return {
    before: index > 0 ? column[index - 1].id : null,
    after: index >= 0 && index < column.length - 1 ? column[index + 1].id : null,
  };
}

// `dwell()` moved to `~/i18n/format` as `formatSince`, together with the
// near-identical `humanise()` that lived in project-settings. The unit
// abbreviations differ by language (French says `min` and `j`), so the words
// have to come from `Intl` rather than be hardcoded here.
