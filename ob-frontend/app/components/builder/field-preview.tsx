// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Upload } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";

import { Markdown } from "~/components/markdown";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";
import { Textarea } from "~/components/ui/textarea";
import type { Field } from "~/lib/types";

/**
 * Renders a field the way a participant will see it.
 *
 * Everything here is inert: the canvas is for arranging and selecting, not for
 * filling in. Controls are disabled and the whole preview is wrapped in
 * `pointer-events-none` by the canvas, so a click selects the field instead of
 * focusing an input the designer can never usefully type into.
 */
export function FieldPreview({ field }: { field: Field }) {
  // The same rendering the participant gets from `FieldInput`, so the canvas
  // shows the paragraph itself rather than a question with no label.
  if (field.type === "text_block") {
    return field.body.trim() ? (
      <Markdown className="text-sm">{field.body}</Markdown>
    ) : (
      <p className="text-sm text-muted-foreground italic">
        <FormattedMessage id="builder.emptyTextBlock" />
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <Label className="flex items-baseline gap-1 text-sm font-medium">
        {field.label || <span className="text-muted-foreground italic">
            <FormattedMessage id="builder.untitledQuestion" />
          </span>}
        {field.required ? <span className="text-destructive">*</span> : null}
      </Label>
      {field.help ? (
        <p className="text-xs text-muted-foreground">{field.help}</p>
      ) : null}
      <Control field={field} />
    </div>
  );
}

function Control({ field }: { field: Field }) {
  const intl = useIntl();

  switch (field.type) {
    case "short_text":
      return <Input disabled placeholder={intl.formatMessage({ id: "preview.shortAnswer" })} />;

    case "long_text":
      return <Textarea disabled rows={3} placeholder={intl.formatMessage({ id: "preview.longAnswer" })} />;

    case "email":
      return <Input disabled type="email" placeholder={intl.formatMessage({ id: "preview.emailPlaceholder" })} />;

    case "number":
      return (
        <Input
          disabled
          type="number"
          placeholder={
            field.min !== null || field.max !== null
              ? intl.formatMessage(
                  { id: "preview.numberRange" },
                  { min: field.min ?? "–", max: field.max ?? "–" },
                )
              : intl.formatMessage({
                  id: field.integer ? "preview.wholeNumber" : "preview.number",
                })
          }
        />
      );

    case "date":
      return <Input disabled type="date" />;

    case "checkbox":
      return (
        <div className="flex items-center gap-2">
          <Checkbox disabled />
          <span className="text-sm text-muted-foreground">
            <FormattedMessage id="field.checkboxYes" />
          </span>
        </div>
      );

    case "single_select":
      return field.options.length === 0 ? (
        <NoOptions />
      ) : (
        <RadioGroup disabled className="gap-2">
          {field.options.map((option) => (
            <div key={option.id} className="flex items-center gap-2">
              <RadioGroupItem value={option.id} disabled />
              <span className="text-sm">{option.label || <Unlabelled />}</span>
            </div>
          ))}
        </RadioGroup>
      );

    case "multi_select":
      return field.options.length === 0 ? (
        <NoOptions />
      ) : (
        <div className="space-y-2">
          {field.options.map((option) => (
            <div key={option.id} className="flex items-center gap-2">
              <Checkbox disabled />
              <span className="text-sm">{option.label || <Unlabelled />}</span>
            </div>
          ))}
          {field.min_selected !== null || field.max_selected !== null ? (
            <p className="text-xs text-muted-foreground">
              {field.max_selected !== null ? (
                <FormattedMessage
                  id="preview.chooseRange"
                  values={{ min: field.min_selected ?? 0, max: field.max_selected }}
                />
              ) : (
                <FormattedMessage
                  id="preview.chooseAtLeast"
                  values={{ min: field.min_selected ?? 0 }}
                />
              )}
            </p>
          ) : null}
        </div>
      );

    case "file":
      return (
        <div className="flex items-center gap-2 rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
          <Upload className="size-4" />
          <span>
            <FormattedMessage id="preview.upload" values={{ max: field.max_files }} />
            {field.accept.length > 0
              ? ` ${intl.formatMessage(
                  { id: "preview.acceptList" },
                  { types: intl.formatList(field.accept, { type: "conjunction" }) },
                )}`
              : ""}
          </span>
        </div>
      );
  }
}

function NoOptions() {
  return (
    <p className="text-sm text-muted-foreground italic">
      <FormattedMessage id="preview.noOptions" />
    </p>
  );
}

function Unlabelled() {
  return (
    <span className="text-muted-foreground italic">
      <FormattedMessage id="preview.unlabelledOption" />
    </span>
  );
}
