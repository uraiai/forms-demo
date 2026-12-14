// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { FormattedMessage } from "react-intl";

import { Markdown } from "~/components/markdown";
import { FileField } from "~/components/participant/file-field";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import { Textarea } from "~/components/ui/textarea";
import { questionDomId } from "~/lib/pages";
import type { Answer, Attachment, Field } from "~/lib/types";

/**
 * The live control a participant fills in. Mirrors `FieldPreview` in the
 * builder, but real: every change produces a typed `Answer` matching the
 * field's kind, which is exactly what ob-service validates against the pinned
 * version.
 */
export function FieldInput({
  field,
  answer,
  disabled,
  issue,
  attachments,
  onChange,
  onAttachmentsChange,
}: {
  field: Field;
  answer: Answer | undefined;
  disabled: boolean;
  /**
   * What submit said about this answer. Shown against the control rather than
   * only in the list at the top of the page: on a paged form that list is
   * often about questions several pages away, and on a long single page it is
   * several screens away.
   */
  issue?: string;
  /** Metadata for the files this submission holds; only the file control uses
   *  it, but it is threaded through here so `Control` stays one switch. */
  attachments: Map<string, Attachment>;
  onChange: (next: Answer | undefined) => void;
  onAttachmentsChange: (change: { added?: Attachment; removed?: string }) => void;
}) {
  // Words to read between questions, not a question: no label, no marker,
  // nothing to answer. Body copy rather than muted, because unlike a
  // description it is the thing on the page at this point.
  if (field.type === "text_block") {
    return <Markdown className="text-sm">{field.body}</Markdown>;
  }

  return (
    <div id={questionDomId(field.id)} className="scroll-mt-6 space-y-2">
      <Label className="flex items-baseline gap-1 text-sm font-medium">
        {field.label}
        {field.required ? <span className="text-destructive">*</span> : null}
      </Label>
      {field.help ? <p className="text-xs text-muted-foreground">{field.help}</p> : null}
      {/* The control itself is a switch over nine kinds; marking it from out
          here keeps that switch about the answer rather than about errors. */}
      <div
        className={
          issue
            ? "[&_input]:border-destructive [&_textarea]:border-destructive"
            : undefined
        }
      >
        <Control
          field={field}
          answer={answer}
          disabled={disabled}
          attachments={attachments}
          onChange={onChange}
          onAttachmentsChange={onAttachmentsChange}
        />
      </div>
      {issue ? (
        <p role="alert" className="text-destructive text-xs">
          {issue}
        </p>
      ) : null}
    </div>
  );
}

function Control({
  field,
  answer,
  disabled,
  attachments,
  onChange,
  onAttachmentsChange,
}: {
  field: Field;
  answer: Answer | undefined;
  disabled: boolean;
  attachments: Map<string, Attachment>;
  onChange: (next: Answer | undefined) => void;
  onAttachmentsChange: (change: { added?: Attachment; removed?: string }) => void;
}) {
  switch (field.type) {
    case "short_text": {
      const value = answer?.type === "short_text" ? answer.value : "";
      return (
        <Input
          value={value}
          disabled={disabled}
          maxLength={field.max_length ?? undefined}
          onChange={(e) => onChange({ type: "short_text", value: e.target.value })}
        />
      );
    }

    case "email": {
      const value = answer?.type === "email" ? answer.value : "";
      return (
        <Input
          type="email"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange({ type: "email", value: e.target.value })}
        />
      );
    }

    case "long_text": {
      const value = answer?.type === "long_text" ? answer.value : "";
      return (
        <Textarea
          rows={4}
          value={value}
          disabled={disabled}
          maxLength={field.max_length ?? undefined}
          onChange={(e) => onChange({ type: "long_text", value: e.target.value })}
        />
      );
    }

    case "number": {
      const value = answer?.type === "number" ? String(answer.value) : "";
      return (
        <Input
          type="number"
          value={value}
          disabled={disabled}
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          step={field.integer ? 1 : "any"}
          // An empty box is *unanswered*, not zero: clearing it must remove the
          // key rather than submit a 0.
          onChange={(e) =>
            onChange(
              e.target.value === ""
                ? undefined
                : { type: "number", value: Number(e.target.value) },
            )
          }
        />
      );
    }

    case "date": {
      const value = answer?.type === "date" ? answer.value : "";
      return (
        <Input
          type="date"
          value={value}
          disabled={disabled}
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          onChange={(e) =>
            onChange(e.target.value === "" ? undefined : { type: "date", value: e.target.value })
          }
        />
      );
    }

    case "checkbox":
      return (
        <div className="flex items-center gap-2">
          <Checkbox
            checked={answer?.type === "checkbox" ? answer.value : false}
            disabled={disabled}
            onCheckedChange={(c) => onChange({ type: "checkbox", value: c === true })}
          />
          <span className="text-sm text-muted-foreground">
            <FormattedMessage id="field.checkboxYes" />
          </span>
        </div>
      );

    case "single_select":
      return (
        <RadioGroup
          value={answer?.type === "single_select" ? answer.value : ""}
          disabled={disabled}
          onValueChange={(v) => onChange({ type: "single_select", value: v })}
          className="gap-2"
        >
          {field.options.map((option) => (
            <label key={option.id} className="flex items-center gap-2 text-sm">
              <RadioGroupItem value={option.id} disabled={disabled} />
              {option.label}
            </label>
          ))}
        </RadioGroup>
      );

    case "multi_select": {
      const chosen = answer?.type === "multi_select" ? answer.value : [];
      return (
        <div className="space-y-2">
          {field.options.map((option) => (
            <label key={option.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={chosen.includes(option.id)}
                disabled={disabled}
                onCheckedChange={(c) => {
                  const next =
                    c === true
                      ? [...chosen, option.id]
                      : chosen.filter((id) => id !== option.id);
                  onChange(next.length === 0 ? undefined : { type: "multi_select", value: next });
                }}
              />
              {option.label}
            </label>
          ))}
        </div>
      );
    }

    case "file":
      return (
        <FileField
          field={field}
          answer={answer}
          disabled={disabled}
          attachments={attachments}
          onChange={onChange}
          onAttachmentsChange={onAttachmentsChange}
        />
      );

    // Rendered by `FieldInput` before it gets here; there is no control.
    case "text_block":
      return null;
  }
}
