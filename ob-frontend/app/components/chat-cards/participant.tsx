// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { DisplayComponentProps, UraiChatDisplayComponents } from "@uraiai/chat-widget-react/ui";

import { AnswerCell } from "~/components/submissions/answer-view";
import { hasOptions } from "~/lib/field-kinds";
import { isBlank } from "~/lib/pages";
import type { Field } from "~/lib/generated/schema";
import type { ParticipantForm } from "~/lib/types";
import { useParticipantForm } from "~/routes/participant/layout";

import { parseAnswersSaved, paths } from "./contract";
import { CardFrame, CardLink, CardReply, CardUnavailable } from "./shell";
import { isQuestion } from "~/lib/field-kinds";

/**
 * The cards the form assistant can show on `/f/ai`.
 *
 * These fetch nothing. The `/f` layout's loader already holds this person's
 * form and answers, revalidates on every switch between the two views, and
 * again on `answers.updated` -- so it is the live data a card should show, and
 * reading it again would only be a second copy that could disagree.
 *
 * English only, like the rest of the participant pages.
 */

interface Question {
  field: Field;
  mandatory: boolean;
  answered: boolean;
}

/** The questions this person is actually being asked, in document order. */
function asked(form: ParticipantForm): Question[] {
  const hidden = new Set(form.logic.hidden);
  const hiddenSections = new Set(form.logic.hidden_sections);
  const required = new Set(form.logic.required);
  return form.schema.sections
    .filter((section) => !hiddenSections.has(section.id))
    .flatMap((section) => section.fields)
    // Text blocks are read, not asked, so they are never "left to answer".
    .filter((field) => isQuestion(field) && !hidden.has(field.id))
    .map((field) => ({
      field,
      mandatory: field.required || required.has(field.id),
      answered: !isBlank(form.answers[field.id]),
    }));
}

/** Rows shown before "and N more": this is read on a phone. */
const ROWS = 6;

function Progress({ sendMessage }: DisplayComponentProps) {
  const form = useParticipantForm();
  const questions = asked(form);
  const done = questions.filter((q) => q.answered).length;
  // Required first: those are what stands between them and submitting.
  const left = questions
    .filter((q) => !q.answered)
    .sort((a, b) => Number(b.mandatory) - Number(a.mandatory));

  return (
    <CardFrame
      title={`${done} of ${questions.length} answered`}
      footer={
        form.editable && left.length ? (
          <CardLink to="/f">Open the form</CardLink>
        ) : null
      }
    >
      {left.length === 0 ? (
        <p className="text-muted-foreground">
          {form.status === "submitted"
            ? "Everything is answered, and you have sent it."
            : "Everything is answered. Submit the form when you are ready."}
        </p>
      ) : (
        <ul className="-mx-1 divide-y">
          {left.slice(0, ROWS).map(({ field, mandatory }) => (
            <li key={field.id} className="flex items-center gap-3 px-1 py-1.5">
              <div className="min-w-0 flex-1">
                <CardLink to={paths.question(field.id)}>
                  <span className="truncate">{field.label}</span>
                </CardLink>
                {mandatory ? <span className="ml-1.5 text-xs text-muted-foreground">Required</span> : null}
              </div>
              {form.editable ? (
                <CardReply sendMessage={sendMessage} text={`Help me answer “${field.label}”.`}>
                  Help
                </CardReply>
              ) : null}
            </li>
          ))}
          {left.length > ROWS ? (
            <li className="px-1 pt-1.5 text-xs text-muted-foreground">
              and {left.length - ROWS} more
            </li>
          ) : null}
        </ul>
      )}
    </CardFrame>
  );
}

function AnswersSaved({ props }: DisplayComponentProps) {
  const form = useParticipantForm();
  const parsed = parseAnswersSaved(props);
  if (!parsed) return <CardUnavailable>This card could not be shown.</CardUnavailable>;

  const fields = new Map(
    form.schema.sections.flatMap((section) => section.fields).map((field) => [field.id, field]),
  );
  // In the order the form asks them, not the order they were written.
  const written = [...fields.values()].filter((field) => parsed.fieldIds.includes(field.id));
  if (written.length === 0) return null;

  return (
    <CardFrame
      title={written.length === 1 ? "Saved to your form" : `${written.length} answers saved to your form`}
      footer={
        form.editable ? (
          <p className="text-xs text-muted-foreground">Check them in the form. Only you can submit.</p>
        ) : null
      }
    >
      <ul className="-mx-1 divide-y">
        {written.map((field) => (
          <li key={field.id} className="flex items-baseline gap-3 px-1 py-1.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs text-muted-foreground">{field.label}</p>
              {/* What the form holds now, not what was written: a later edit
                  in the form shows here too. */}
              <AnswerCell
                answer={form.answers[field.id]}
                options={hasOptions(field) ? field.options : []}
              />
            </div>
            {form.editable ? <CardLink to={paths.question(field.id)}>Edit</CardLink> : null}
          </li>
        ))}
      </ul>
    </CardFrame>
  );
}

/** Module-level for a stable identity; see `TEAM_DISPLAY_COMPONENTS`. */
export const PARTICIPANT_DISPLAY_COMPONENTS: UraiChatDisplayComponents = {
  Progress,
  AnswersSaved,
};
