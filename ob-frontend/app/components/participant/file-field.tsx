// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useRef, useState } from "react";
import { Loader2, Paperclip, Upload, X } from "lucide-react";

import { Button } from "~/components/ui/button";
import { ApiError, apiFetch } from "~/lib/api";
import { formatBytes } from "~/lib/files";
import type { Answer, Attachment, DetachResult, Field, UploadResult } from "~/lib/types";

/**
 * The file question's control.
 *
 * Uploads go straight to the service as multipart, one request per file, and
 * the service — not this component — owns the resulting answer: it appends the
 * new attachment id to the draft itself and returns the question's new answer,
 * which is applied here. That is what stops a file being stored but left
 * unreferenced if an autosave were to fail in between.
 *
 * Every rule shown here (`accept`, size, count) is enforced again server-side.
 * These are for a fast, obvious "no" before a slow upload, never the real check.
 */
export function FileField({
  field,
  answer,
  disabled,
  attachments,
  onChange,
  onAttachmentsChange,
}: {
  field: Field & { type: "file" };
  answer: Answer | undefined;
  disabled: boolean;
  /** Metadata for every file this submission holds, keyed by id. */
  attachments: Map<string, Attachment>;
  onChange: (next: Answer | undefined) => void;
  onAttachmentsChange: (change: { added?: Attachment; removed?: string }) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ids = answer?.type === "file" ? answer.value : [];
  const full = ids.length >= field.max_files;

  async function upload(files: FileList) {
    setError(null);
    setBusy(true);
    try {
      // One request each, in order, so a rejected file does not take the rest
      // of the batch with it and the count is checked against storage.
      for (const file of Array.from(files)) {
        const body = new FormData();
        body.append("file", file);

        const result = await apiFetch<UploadResult>(
          `/api/p/attachments?field_id=${encodeURIComponent(field.id)}`,
          { method: "POST", body },
        );

        onAttachmentsChange({ added: result.attachment });
        onChange(result.answer ?? undefined);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
      // Clearing it means re-picking the same file still fires `change`.
      if (input.current) input.current.value = "";
    }
  }

  async function remove(id: string) {
    setError(null);
    setBusy(true);
    try {
      const result = await apiFetch<DetachResult>(`/api/p/attachments/${id}`, {
        method: "DELETE",
      });
      onAttachmentsChange({ removed: id });
      onChange(result.answer ?? undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {ids.length > 0 ? (
        <ul className="space-y-1.5">
          {ids.map((id) => {
            const file = attachments.get(id);
            return (
              <li
                key={id}
                className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
              >
                <a
                  href={`/api/p/attachments/${id}`}
                  className="inline-flex min-w-0 items-center gap-2 hover:underline"
                >
                  <Paperclip className="size-3.5 shrink-0" />
                  <span className="truncate">{file?.filename ?? "Attached file"}</span>
                </a>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  {file ? formatBytes(file.size_bytes) : null}
                  {disabled ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${file?.filename ?? "this file"}`}
                      disabled={busy}
                      onClick={() => remove(id)}
                    >
                      <X className="size-3.5" />
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {disabled ? null : (
        <>
          {/* Hidden from the accessibility tree, not just from view: the
              button below is the control, and leaving the native input exposed
              too would put two "choose a file" controls in the tab order for
              one action. */}
          <input
            ref={input}
            type="file"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            accept={field.accept.length > 0 ? field.accept.join(",") : undefined}
            multiple={field.max_files > 1}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) void upload(e.target.files);
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={busy || full}
            onClick={() => input.current?.click()}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            {busy ? "Uploading…" : ids.length > 0 ? "Add another" : "Choose a file"}
          </Button>
        </>
      )}

      <p className="text-xs text-muted-foreground">
        {full
          ? `That is the maximum of ${field.max_files} file${field.max_files === 1 ? "" : "s"}. Remove one to add another.`
          : describe(field)}
      </p>

      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

function describe(field: Field & { type: "file" }): string {
  const kinds = field.accept.length > 0 ? field.accept.join(", ") : "Any file type";
  const size = field.max_size_bytes ? `, up to ${formatBytes(field.max_size_bytes)} each` : "";
  const count = field.max_files === 1 ? "one file" : `up to ${field.max_files} files`;
  return `${kinds} — ${count}${size}.`;
}

/**
 * The service answers a rejected upload with the same `issues` shape the rest
 * of the form uses, so the field's own message is what gets shown.
 */
function message(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.issues && error.issues.length > 0) return error.issues[0].message;
    if (error.code === "file_too_large") return "That file is too large to upload.";
    if (error.status === 409) return "This form is no longer accepting changes.";
  }
  return "That upload did not go through. Try again.";
}
