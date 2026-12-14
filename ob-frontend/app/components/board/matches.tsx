// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, type ReactNode } from "react";

import type { ResponseMatch } from "~/lib/types";

/**
 * Why a card survived the board's search, made available to the card itself.
 *
 * Context rather than a prop because the only thing between the board and a
 * card face is the column that holds it, and a column has no opinion about a
 * search -- threading the hits through it, the tray and the drag overlay would
 * put the same prop in four places that do not otherwise know the feature
 * exists.
 *
 * `null` means nobody is searching, which is not the same as searching and
 * matching nothing: the board has already narrowed itself in that case, so a
 * card that reaches here with no entry is one drawn while no query was set.
 */
const MatchContext = createContext<Map<string, ResponseMatch[]> | null>(null);

export function MatchProvider({
  matches,
  children,
}: {
  matches: Map<string, ResponseMatch[]> | null;
  children: ReactNode;
}) {
  return <MatchContext.Provider value={matches}>{children}</MatchContext.Provider>;
}

/** The hits for one card's submission, or none when it has no submission yet. */
export function useCardMatches(submissionId: string | null): ResponseMatch[] {
  const matches = useContext(MatchContext);
  return (submissionId && matches?.get(submissionId)) || [];
}
