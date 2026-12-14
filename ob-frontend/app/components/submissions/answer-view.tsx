// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Check, Minus, Paperclip } from "lucide-react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";

import { Badge } from "~/components/ui/badge";
import { formatBytes } from "~/i18n/format";
import type { Answer, Attachment, Choice } from "~/lib/types";

/**
 * Rendering a stored answer.
 *
 * Answers come back in the same tagged shape the participant side writes, so
 * this switch is exhaustive by construction: adding a field kind in Rust
 * regenerates `Answer` and TypeScript flags every renderer that has not caught
 * up.
 *
 * Select answers carry the option **id**, and file answers an attachment id.
 * Both are looked up in metadata that travels with the response — the column's
 * option list, which holds every id ever offered for that question, and the
 * payload's attachment list — so an answer given against an older version still
 * reads as words rather than as `opt_7f3a`.
 */
export function labelFor(options: Choice[], id: string): string {
  return options.find((o) => o.id === id)?.label ?? id;
}

/** What a file answer needs to become readable: names for its ids, and where
 *  to download each one. */
export interface FileLinks {
  files: Map<string, Attachment>;
  hrefFor: (attachmentId: string) => string;
}

/** A skipped question. An absence, not an empty string — so it says so. */
export function Skipped({ label = "—" }: { label?: string }) {
  return <span className="text-muted-foreground">{label}</span>;
}

/**
 * One table cell. Kept to a single line: the table is for scanning across
 * respondents, and the full text is one click away in the submission view.
 */
export function AnswerCell({
  answer,
  options,
  links,
}: {
  answer: Answer | undefined;
  options: Choice[];
  links?: FileLinks;
}) {
  const intl = useIntl();
  if (!answer) return <Skipped />;

  switch (answer.type) {
    case "short_text":
    case "long_text":
    case "email":
      return <span className="line-clamp-1 break-all">{answer.value}</span>;

    case "number":
      return <span className="tabular-nums">{answer.value}</span>;

    case "date":
      return <span className="tabular-nums">{answer.value}</span>;

    case "checkbox":
      return answer.value ? (
        <span className="inline-flex items-center gap-1">
          <Check className="size-3.5" /> <FormattedMessage id="answer.yes" />
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <Minus className="size-3.5" /> <FormattedMessage id="answer.no" />
        </span>
      );

    case "single_select":
      return <span className="line-clamp-1">{labelFor(options, answer.value)}</span>;

    case "multi_select":
      return (
        <span className="line-clamp-1">
          {answer.value.map((id) => labelFor(options, id)).join(", ")}
        </span>
      );

    case "file":
      return (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="line-clamp-1">
            {answer.value.length === 1 && links ? (
              name(links, answer.value[0])
            ) : (
              <FormattedMessage id="answer.fileCount" values={{ count: answer.value.length }} />
            )}
          </span>
        </span>
      );
  }
}

/**
 * One answer in the single-submission view, where there is room to show all of
 * it — long text keeps its line breaks, and a multi-select shows each choice.
 */
export function AnswerBlock({
  answer,
  options,
  links,
}: {
  answer: Answer | undefined;
  options: Choice[];
  links?: FileLinks;
}) {
  const intl = useIntl();
  if (!answer) return <Skipped label={intl.formatMessage({ id: "answer.skipped" })} />;

  switch (answer.type) {
    case "long_text":
      return <p className="whitespace-pre-wrap">{answer.value}</p>;

    case "short_text":
    case "email":
      return <p className="break-all">{answer.value}</p>;

    case "multi_select":
      return answer.value.length === 0 ? (
        <Skipped label={intl.formatMessage({ id: "answer.nothingChosen" })} />
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {answer.value.map((id) => (
            <Badge key={id} variant="secondary">
              {labelFor(options, id)}
            </Badge>
          ))}
        </div>
      );

    case "file":
      return (
        <ul className="space-y-1">
          {answer.value.map((id) => {
            const file = links?.files.get(id);
            return (
              <li key={id}>
                {/* A download, never an inline view: the service serves these
                    with Content-Disposition: attachment for the same reason. */}
                <a
                  href={links?.hrefFor(id)}
                  className="inline-flex items-center gap-1.5 hover:underline"
                >
                  <Paperclip className="size-3.5 shrink-0" />
                  {name(links, id, intl)}
                </a>
                {file ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {formatBytes(intl, file.size_bytes)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      );

    default:
      return (
        <p>
          <AnswerCell answer={answer} options={options} />
        </p>
      );
  }
}

/** A file that no longer has metadata was deleted after the answer was stored;
 *  saying so beats showing a bare uuid. */
function name(links: FileLinks | undefined, id: string, intl?: IntlShape): string {
  return (
    links?.files.get(id)?.filename ??
    (intl ? intl.formatMessage({ id: "answer.deletedFile" }) : "Deleted file")
  );
}
