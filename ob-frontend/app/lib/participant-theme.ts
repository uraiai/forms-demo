// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useMatches } from "react-router";

import type { ParticipantTheme } from "~/lib/types";

/**
 * What a participant route puts in its `handle` to be drawn in its form's
 * palette: a reader from its own loader data to the theme.
 *
 * A function of the data rather than a value, because the theme is the form's
 * and only the loader knows the form. It may return nothing -- an expired link
 * or an unknown join form has no form to ask -- and the page is still a
 * participant page, so it gets the default rather than the team app's look.
 */
export interface ParticipantThemeHandle {
  participantTheme: (data: unknown) => ParticipantTheme | null | undefined;
}

/** What the column defaults to, and what a participant page without a form gets. */
export const DEFAULT_PARTICIPANT_THEME: ParticipantTheme = "rose";

/**
 * The palette for the page being rendered, or `null` on a team page.
 *
 * The deepest route that declares one decides, so `/f/ai` takes the `f`
 * layout's answer and a future child could override it. Read in `Layout`,
 * which also wraps the error boundary -- a loader that threw leaves `data`
 * undefined, and that is the default's case too.
 */
export function useParticipantTheme(): ParticipantTheme | null {
  const matches = useMatches();
  for (let i = matches.length - 1; i >= 0; i--) {
    const handle = matches[i].handle as
      Partial<ParticipantThemeHandle> | undefined;
    if (handle?.participantTheme) {
      return (
        handle.participantTheme(matches[i].loaderData) ??
        DEFAULT_PARTICIPANT_THEME
      );
    }
  }
  return null;
}
