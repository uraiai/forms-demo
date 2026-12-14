// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";

import { MarkdownEditor } from "~/components/markdown-editor";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import type { en } from "~/i18n/en";
import { FIELD_KIND } from "~/i18n/labels";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Separator } from "~/components/ui/separator";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import { FIELD_KINDS, isQuestion, type FieldType } from "~/lib/field-kinds";
import * as edit from "~/lib/schema-edit";
import type { Field, FormSchema, Section } from "~/lib/types";

export type Selection =
  | { kind: "form" }
  | { kind: "field"; id: string }
  | { kind: "section"; id: string }
  | null;

/**
 * Form metadata lives on the `forms` row, not inside the schema document, so it
 * saves through `PATCH /api/forms/:id` rather than the draft PUT. Keeping the
 * two apart is what lets a title change apply immediately while schema edits
 * stay versioned.
 */
export interface FormMeta {
  title: string;
  description: string | null;
  opens_at: string | null;
  closes_at: string | null;
}

export function PropertiesPanel({
  schema,
  selection,
  onChange,
  formMeta,
  onFormMetaChange,
}: {
  schema: FormSchema;
  selection: Selection;
  onChange: (next: FormSchema) => void;
  formMeta: FormMeta;
  onFormMetaChange: (patch: Partial<FormMeta>) => void;
}) {
  if (!selection) {
    return (
      <Placeholder>
        Select the form title, a section, or a question on the left to edit its
        settings.
      </Placeholder>
    );
  }

  if (selection.kind === "form") {
    return (
      <FormProperties
        meta={formMeta}
        onChange={onFormMetaChange}
        schema={schema}
        onSchemaChange={onChange}
      />
    );
  }

  if (selection.kind === "section") {
    const section = schema.sections.find((s) => s.id === selection.id);
    if (!section) return <Placeholder>
      <FormattedMessage id="props.sectionGone" />
    </Placeholder>;
    return <SectionProperties section={section} schema={schema} onChange={onChange} />;
  }

  const field = schema.sections.flatMap((s) => s.fields).find((f) => f.id === selection.id);
  if (!field) return <Placeholder>
      <FormattedMessage id="props.questionGone" />
    </Placeholder>;
  return <FieldProperties field={field} schema={schema} onChange={onChange} />;
}

function FormProperties({
  meta,
  onChange,
  schema,
  onSchemaChange,
}: {
  meta: FormMeta;
  onChange: (patch: Partial<FormMeta>) => void;
  /** Pagination is part of the document, not the form row: a page break is
   *  section structure, so it is versioned with the sections it breaks. */
  schema: FormSchema;
  onSchemaChange: (next: FormSchema) => void;
}) {
  const intl = useIntl();
  return (
    <div className="space-y-4">
      <Heading>
        <FormattedMessage id="props.heading.form" />
      </Heading>
      <Field label="props.form.title">
        <Input
          value={meta.title}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder={intl.formatMessage({ id: "props.form.titlePlaceholder" })}
        />
      </Field>
      <Field label="props.form.description" hint="props.form.descriptionHint">
        <MarkdownEditor
          aria-label={intl.formatMessage({ id: "props.form.description" })}
          context={meta.title}
          value={meta.description ?? ""}
          onChange={(md) => onChange({ description: md || null })}
        />
      </Field>
      <Separator />
      <Field label="props.form.pages" hint="props.form.pagesHint">
        <Select
          // A document read by a service older than pages has no `pagination`
          // at all; that is a single-page form, not an empty control.
          value={schema.pagination ?? "single"}
          onValueChange={(v) =>
            onSchemaChange(edit.setPagination(schema, v as FormSchema["pagination"]))
          }
        >
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="single">
              <FormattedMessage id="props.form.pagesSingle" />
            </SelectItem>
            <SelectItem value="paged">
              <FormattedMessage id="props.form.pagesPaged" />
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Separator />
      <Field label="props.form.opens" hint="props.form.opensHint">
        <Input
          type="datetime-local"
          value={toLocalInput(meta.opens_at)}
          onChange={(e) => onChange({ opens_at: fromLocalInput(e.target.value) })}
        />
      </Field>
      <Field label="props.form.closes" hint="props.form.closesHint">
        <Input
          type="datetime-local"
          value={toLocalInput(meta.closes_at)}
          onChange={(e) => onChange({ closes_at: fromLocalInput(e.target.value) })}
        />
      </Field>
    </div>
  );
}

/** `datetime-local` speaks local wall-clock time; the API speaks UTC ISO. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function SectionProperties({
  section,
  schema,
  onChange,
}: {
  section: Section;
  schema: FormSchema;
  onChange: (next: FormSchema) => void;
}) {
  const intl = useIntl();
  return (
    <div className="space-y-4">
      <Heading>
        <FormattedMessage id="props.heading.section" />
      </Heading>
      <Field label="props.form.title">
        <Input
          value={section.title}
          onChange={(e) =>
            onChange(edit.updateSection(schema, section.id, { title: e.target.value }))
          }
        />
      </Field>
      <Field label="props.form.description" hint="props.section.descriptionHint">
        {/* Keyed so each section gets its own editor, and its own undo
            history, rather than one instance retyped between them. */}
        <MarkdownEditor
          key={section.id}
          aria-label={intl.formatMessage({ id: "props.section.description" })}
          context={section.title}
          value={section.description ?? ""}
          onChange={(md) =>
            onChange(edit.updateSection(schema, section.id, { description: md || null }))
          }
        />
      </Field>
      {schema.pagination === "paged" && schema.sections[0]?.id !== section.id ? (
        <>
          <Separator />
          <Field label="props.form.pages" hint="props.section.continuesHint">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={section.continues_page === true}
                onCheckedChange={(c) =>
                  onChange(
                    edit.updateSection(schema, section.id, { continues_page: c === true }),
                  )
                }
              />
              <FormattedMessage id="props.section.continues" />
            </label>
          </Field>
        </>
      ) : null}
      {/* Keyed by section for the same reason the question block is: React
          reuses this instance when the selection changes, and `defaultOpen`
          only applies at mount. Open when the section already carries a
          condition, so a condition is never invisible. */}
      <Collapsible key={section.id} defaultOpen={Boolean(section.visible_if)}>
        <CollapsibleTrigger
          className={cn(
            "flex w-full items-center gap-1.5 rounded-md py-1 text-sm font-medium",
            "text-muted-foreground hover:text-foreground",
            "focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none",
            "[&[data-panel-open]>svg]:rotate-90",
          )}
        >
          <ChevronRight className="size-3.5 transition-transform" />
          <FormattedMessage id="props.question.advanced" />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-3">
          <Field label="props.section.visibleIf" hint="props.section.visibleIfHint">
            <Textarea
              rows={2}
              className="font-mono text-xs"
              value={section.visible_if ?? ""}
              onChange={(e) =>
                onChange(
                  edit.updateSection(schema, section.id, {
                    visible_if: e.target.value.trim() === "" ? undefined : e.target.value,
                  }),
                )
              }
              placeholder={intl.formatMessage({ id: "props.question.visibleIfPlaceholder" })}
            />
          </Field>
        </CollapsibleContent>
      </Collapsible>

      <Separator />
      <Button
        variant="outline"
        size="sm"
        className="text-destructive"
        onClick={() => onChange(edit.removeSection(schema, section.id))}
      >
        <Trash2 className="size-4" /> <FormattedMessage id="props.section.delete" />
      </Button>
    </div>
  );
}

function FieldProperties({
  field,
  schema,
  onChange,
}: {
  field: Field;
  schema: FormSchema;
  onChange: (next: FormSchema) => void;
}) {
  const intl = useIntl();
  const hasAdvanced = Boolean(field.key || field.visible_if || field.required_if);
  const set = (next: Field) => onChange(edit.replaceField(schema, field.id, next));
  // A text block has words and, optionally, a condition -- none of the
  // settings that describe an answer.
  const question = isQuestion(field);

  return (
    <div className="space-y-4">
      <Heading>
        <FormattedMessage id={question ? "props.heading.question" : "props.heading.textBlock"} />
      </Heading>

      <Field label="props.question.type" hint="props.question.typeHint">
        <Select
          value={field.type}
          // Without `items` the closed trigger shows the raw value (`short_text`)
          // rather than the name the list offers.
          items={FIELD_KINDS.map((k) => ({
            value: k.type,
            label: intl.formatMessage({ id: FIELD_KIND[k.type]! }),
          }))}
          onValueChange={(v) =>
            onChange(edit.changeFieldType(schema, field.id, v as FieldType))
          }
        >
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {FIELD_KINDS.map((k) => (
              <SelectItem key={k.type} value={k.type}>
                <FormattedMessage id={FIELD_KIND[k.type]!} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {question ? (
        <>
          <Field label="props.question.label">
            <Input
              value={field.label}
              placeholder={intl.formatMessage({ id: "props.question.labelPlaceholder" })}
              onChange={(e) => onChange(edit.updateField(schema, field.id, { label: e.target.value }))}
            />
          </Field>

          <Field label="props.question.help" hint="props.question.helpHint">
            <Textarea
              rows={2}
              value={field.help ?? ""}
              onChange={(e) =>
                onChange(edit.updateField(schema, field.id, { help: e.target.value || null }))
              }
            />
          </Field>

          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={field.required}
              onCheckedChange={(c) =>
                onChange(edit.updateField(schema, field.id, { required: c === true }))
              }
            />
            <FormattedMessage id="props.question.required" />
          </label>
        </>
      ) : null}

      <Separator />
      <TypeSettings field={field} set={set} schema={schema} onChange={onChange} />
      <Separator />

      {/* Folded away by default. A name and a condition are power-user
          settings: most questions never need either, and leaving three more
          controls open pushed the type settings below the fold. Open when the
          question already carries one, so a condition is never invisible. */}
      {/* Keyed by field: `defaultOpen` only applies at mount, and React reuses
          this instance when the selection changes, so without the key a
          question would inherit whatever the previous one decided. */}
      <Collapsible key={field.id} defaultOpen={hasAdvanced}>
        <CollapsibleTrigger
          className={cn(
            "flex w-full items-center gap-1.5 rounded-md py-1 text-sm font-medium",
            "text-muted-foreground hover:text-foreground",
            "focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none",
            // Base UI marks the trigger, and the chevron that turns is its child.
            "[&[data-panel-open]>svg]:rotate-90",
          )}
        >
          <ChevronRight className="size-3.5 transition-transform" />
          <FormattedMessage id="props.question.advanced" />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-3">
          {question ? (
            <Field label="props.question.key" hint="props.question.keyHint">
              <Input
                value={field.key ?? ""}
                onChange={(e) =>
                  onChange(
                    edit.updateField(schema, field.id, {
                      key: e.target.value.trim() === "" ? undefined : e.target.value.trim(),
                    }),
                  )
                }
                placeholder={intl.formatMessage({ id: "props.question.keyPlaceholder" })}
              />
            </Field>
          ) : null}

          <Field label="props.question.visibleIf" hint="props.question.visibleIfHint">
            <Textarea
              rows={2}
              className="font-mono text-xs"
              value={field.visible_if ?? ""}
              onChange={(e) =>
                onChange(
                  edit.updateField(schema, field.id, {
                    visible_if: e.target.value.trim() === "" ? undefined : e.target.value,
                  }),
                )
              }
              placeholder={intl.formatMessage({ id: "props.question.visibleIfPlaceholder" })}
            />
          </Field>

          {question ? (
            <Field label="props.question.requiredIf" hint="props.question.requiredIfHint">
              <Textarea
                rows={2}
                className="font-mono text-xs"
                value={field.required_if ?? ""}
                onChange={(e) =>
                  onChange(
                    edit.updateField(schema, field.id, {
                      required_if: e.target.value.trim() === "" ? undefined : e.target.value,
                    }),
                  )
                }
                placeholder={intl.formatMessage({ id: "props.question.requiredIfPlaceholder" })}
              />
            </Field>
          ) : null}
        </CollapsibleContent>
      </Collapsible>

      <Separator />

      <Button
        variant="outline"
        size="sm"
        className="text-destructive"
        onClick={() => onChange(edit.removeField(schema, field.id))}
      >
        <Trash2 className="size-4" />{" "}
        <FormattedMessage id={question ? "props.question.delete" : "props.textBlock.delete"} />
      </Button>
    </div>
  );
}

/**
 * Per-type settings. `field` is narrowed by its `type` in each branch, so each
 * editor builds a complete, correctly-typed replacement field.
 */
function TypeSettings({
  field,
  set,
  schema,
  onChange,
}: {
  field: Field;
  set: (next: Field) => void;
  schema: FormSchema;
  onChange: (next: FormSchema) => void;
}) {
  const intl = useIntl();
  switch (field.type) {
    case "text_block":
      return (
        <Field label="props.textBlock.body" hint="props.textBlock.bodyHint">
          <MarkdownEditor
            aria-label={intl.formatMessage({ id: "props.textBlock.body" })}
            value={field.body}
            onChange={(md) => set({ ...field, body: md })}
          />
        </Field>
      );

    case "short_text":
    case "long_text":
      return (
        <Field label="props.maxLength" hint="props.maxLengthHint">
          <NumberInput
            value={field.max_length}
            onChange={(n) => set({ ...field, max_length: n })}
          />
        </Field>
      );

    case "number":
      return (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="props.minimum">
              <NumberInput value={field.min} onChange={(n) => set({ ...field, min: n })} />
            </Field>
            <Field label="props.maximum">
              <NumberInput value={field.max} onChange={(n) => set({ ...field, max: n })} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={field.integer}
              onCheckedChange={(c) => set({ ...field, integer: c === true })}
            />
            <FormattedMessage id="props.wholeNumbers" />
          </label>
        </div>
      );

    case "date":
      return (
        <div className="grid grid-cols-2 gap-3">
          <Field label="props.earliest">
            <Input
              type="date"
              value={field.min ?? ""}
              onChange={(e) => set({ ...field, min: e.target.value || null })}
            />
          </Field>
          <Field label="props.latest">
            <Input
              type="date"
              value={field.max ?? ""}
              onChange={(e) => set({ ...field, max: e.target.value || null })}
            />
          </Field>
        </div>
      );

    case "single_select":
      return <Options field={field} schema={schema} onChange={onChange} />;

    case "multi_select":
      return (
        <div className="space-y-4">
          <Options field={field} schema={schema} onChange={onChange} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="props.minChoices">
              <NumberInput
                value={field.min_selected}
                onChange={(n) => set({ ...field, min_selected: n })}
              />
            </Field>
            <Field label="props.maxChoices">
              <NumberInput
                value={field.max_selected}
                onChange={(n) => set({ ...field, max_selected: n })}
              />
            </Field>
          </div>
        </div>
      );

    case "file":
      return (
        <div className="space-y-4">
          <Field label="props.maxFiles">
            <NumberInput
              value={field.max_files}
              onChange={(n) => set({ ...field, max_files: n ?? 1 })}
            />
          </Field>
          <Field label="props.acceptedTypes" hint="props.acceptedTypesHint">
            <Input
              value={field.accept.join(", ")}
              onChange={(e) =>
                set({
                  ...field,
                  accept: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </Field>
        </div>
      );

    case "email":
    case "checkbox":
      return <p className="text-sm text-muted-foreground">
      <FormattedMessage id="props.noExtraSettings" />
    </p>;
  }
}

function Options({
  field,
  schema,
  onChange,
}: {
  field: Field & { type: "single_select" | "multi_select" };
  schema: FormSchema;
  onChange: (next: FormSchema) => void;
}) {
  const intl = useIntl();
  return (
    <div className="space-y-2">
      <Label className="text-xs text-muted-foreground">Options</Label>
      {field.options.map((option) => (
        <div key={option.id} className="flex items-center gap-1">
          <Input
            value={option.label}
            placeholder={intl.formatMessage({ id: "props.optionPlaceholder" })}
            onChange={(e) =>
              onChange(edit.updateOption(schema, field.id, option.id, e.target.value))
            }
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={intl.formatMessage({ id: "props.removeOption" })}
            onClick={() => onChange(edit.removeOption(schema, field.id, option.id))}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      ))}
      <Button variant="ghost" size="sm" onClick={() => onChange(edit.addOption(schema, field.id))}>
        <Plus className="size-4" /> <FormattedMessage id="props.addOption" />
      </Button>
    </div>
  );
}

function NumberInput({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (n: number | null) => void;
}) {
  return (
    <Input
      type="number"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
    />
  );
}

/** Takes message *ids*, so the 20-odd call sites below stay one line each. */
function Field({
  label,
  hint,
  children,
}: {
  label: MessageId;
  hint?: MessageId;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        <FormattedMessage id={label} />
      </Label>
      {children}
      {hint ? (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage id={hint} />
        </p>
      ) : null}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h2 className="text-sm font-medium">{children}</h2>;
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

type MessageId = keyof typeof en;
