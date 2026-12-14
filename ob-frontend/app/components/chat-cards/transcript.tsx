// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext } from "react";
import { FormattedMessage } from "react-intl";
import type { DisplayComponentProps, UraiChatDisplayComponents } from "@uraiai/chat-widget-react/ui";

import { AnswerCell } from "~/components/submissions/answer-view";
import type { Answer } from "~/lib/generated/schema";
import type { AskedField } from "~/lib/types";

import { parseAnswersSaved } from "./contract";
import { CardFrame, CardUnavailable } from "./shell";

/**
 * The form assistant's cards, as the team sees them in a participant's
 * transcript on the response page.
 *
 * Not the participant's own cards: those read the `/f` layout's live data and
 * link into the participant's form, and neither exists here. These read the
 * response the page already loaded, through `TranscriptData`, and link nowhere
 * -- the answers are on the same page.
 */

export interface TranscriptDataValue {
  /** The questions this participant's version asked, in order. */
  fields: AskedField[];
  answers: Record<string, Answer>;
}

export const TranscriptData = createContext<TranscriptDataValue | null>(null);

/**
 * Where the assistant showed the participant how far they had got.
 *
 * Only a marker. The card rendered from the answers as they were at that
 * moment, which nothing kept -- and the answers as they are now would be a
 * different picture presented as the same one.
 */
function Progress() {
  return (
    <p className="my-2 text-xs text-muted-foreground">
      <FormattedMessage id="transcript.progress" />
    </p>
  );
}

/** Which questions the assistant wrote, with what the response holds now. */
function AnswersSaved({ props }: DisplayComponentProps) {
  const data = useContext(TranscriptData);
  const parsed = parseAnswersSaved(props);
  if (!data || !parsed) {
    return (
      <CardUnavailable>
        <FormattedMessage id="transcript.unavailable" />
      </CardUnavailable>
    );
  }

  // In the order the form asks them, not the order they were written. A field
  // this version did not ask is dropped rather than shown by id.
  const written = data.fields.filter((field) => parsed.fieldIds.includes(field.field_id));
  if (written.length === 0) return null;

  return (
    <CardFrame
      title={<FormattedMessage id="transcript.saved.title" values={{ count: written.length }} />}
      footer={
        <p className="text-xs text-muted-foreground">
          <FormattedMessage id="transcript.saved.footer" />
        </p>
      }
    >
      <ul className="-mx-1 divide-y">
        {written.map((field) => (
          <li key={field.field_id} className="px-1 py-1.5">
            <p className="truncate text-xs text-muted-foreground">{field.label}</p>
            <AnswerCell answer={data.answers[field.field_id]} options={field.options} />
          </li>
        ))}
      </ul>
    </CardFrame>
  );
}

/** Module-level for a stable identity, like the other card maps. */
export const TRANSCRIPT_DISPLAY_COMPONENTS: UraiChatDisplayComponents = {
  Progress,
  AnswersSaved,
};
