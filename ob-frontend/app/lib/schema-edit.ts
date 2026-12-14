// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helpers for editing a FormSchema. Kept out of the component so the
 * document transformations stay testable and the builder stays about rendering.
 *
 * Every function returns a new document rather than mutating, so React sees a
 * changed reference and the autosave effect fires.
 */
import { newFieldId, newOptionId, newSectionId } from "./ids";
import { defaultKind, fieldTitle, type FieldType } from "./field-kinds";
import type { Field, FormSchema, Section } from "./generated/schema";

export function emptySchema(): FormSchema {
  return { schema_version: 1, pagination: "single", sections: [] };
}

/**
 * Switches the form between one long page and one page at a time.
 *
 * Section-level `continues_page` flags are left alone when switching back to a
 * single page: they mean nothing there, and an author who tries paged, thinks
 * better of it and tries again should find their page breaks where they left
 * them.
 */
export function setPagination(
  schema: FormSchema,
  pagination: FormSchema["pagination"],
): FormSchema {
  return { ...schema, pagination };
}

export function addSection(schema: FormSchema): FormSchema {
  const section: Section = {
    id: newSectionId(),
    title: `Section ${schema.sections.length + 1}`,
    description: null,
    fields: [],
  };
  return { ...schema, sections: [...schema.sections, section] };
}

export function removeSection(schema: FormSchema, sectionId: string): FormSchema {
  return { ...schema, sections: schema.sections.filter((s) => s.id !== sectionId) };
}

export function updateSection(
  schema: FormSchema,
  sectionId: string,
  patch: Partial<Omit<Section, "id" | "fields">>,
): FormSchema {
  return mapSection(schema, sectionId, (s) => ({ ...s, ...patch }));
}

export function addField(
  schema: FormSchema,
  sectionId: string,
  type: FieldType,
): FormSchema {
  return mapSection(schema, sectionId, (s) => ({
    ...s,
    fields: [
      ...s.fields,
      { id: newFieldId(), label: "", help: null, required: false, ...defaultKind(type) } as Field,
    ],
  }));
}

export function removeField(schema: FormSchema, fieldId: string): FormSchema {
  return {
    ...schema,
    sections: schema.sections.map((s) => ({
      ...s,
      fields: s.fields.filter((f) => f.id !== fieldId),
    })),
  };
}

export function updateField(
  schema: FormSchema,
  fieldId: string,
  patch: Partial<Field>,
): FormSchema {
  return mapField(schema, fieldId, (f) => ({ ...f, ...patch }) as Field);
}

/**
 * Replaces a field wholesale. The properties panel narrows a field by its
 * `type` before editing, so it can build a complete, correctly-typed
 * replacement -- which keeps per-type config edits type-safe instead of
 * spreading loose partials over a discriminated union.
 */
export function replaceField(
  schema: FormSchema,
  fieldId: string,
  field: Field,
): FormSchema {
  return mapField(schema, fieldId, () => field);
}

/**
 * Switching a field's type resets its per-type configuration -- there is no
 * meaningful way to carry a date range onto a select. Identity and the shared
 * properties survive, so answers already keyed to this field id stay attached.
 */
export function changeFieldType(
  schema: FormSchema,
  fieldId: string,
  type: FieldType,
): FormSchema {
  return mapField(schema, fieldId, (f) => {
    // A text block asks nothing, so the answer-only settings go -- publishing
    // would refuse them -- and the author's words move into its body rather
    // than into a label nobody is shown. Its visibility condition stays.
    if (type === "text_block") {
      return {
        id: f.id,
        label: "",
        help: null,
        required: false,
        visible_if: f.visible_if,
        type,
        body: f.type === "text_block" ? f.body : [f.label, f.help].filter(Boolean).join("\n\n"),
      };
    }
    return {
      id: f.id,
      // Identity and everything not tied to the answer's shape survives. The key
      // and the conditions especially: dropping a key would break every
      // expression naming it, and dropping a condition would silently show a
      // question to everyone.
      key: f.key,
      // Back from a text block, its opening words are the best label on offer.
      label: f.type === "text_block" ? fieldTitle(f) : f.label,
      help: f.help,
      required: f.required,
      visible_if: f.visible_if,
      required_if: f.required_if,
      ...defaultKind(type),
    } as Field;
  });
}

/**
 * Ordering is array position and nothing else -- there is no `position` column
 * to re-sequence, which is a large part of why the schema is a nested document
 * rather than normalized tables.
 */
export function locateField(
  schema: FormSchema,
  fieldId: string,
): { sectionId: string; index: number } | null {
  for (const section of schema.sections) {
    const index = section.fields.findIndex((f) => f.id === fieldId);
    if (index !== -1) return { sectionId: section.id, index };
  }
  return null;
}

/**
 * Moves a field to an arbitrary position, possibly in another section. One
 * function covers reorder-within and move-across, so the drag handler does not
 * need to care which is happening.
 */
export function moveFieldTo(
  schema: FormSchema,
  fieldId: string,
  toSectionId: string,
  toIndex: number,
): FormSchema {
  const from = locateField(schema, fieldId);
  if (!from) return schema;

  const field = schema.sections
    .find((s) => s.id === from.sectionId)
    ?.fields[from.index];
  if (!field) return schema;

  const withoutField = schema.sections.map((s) =>
    s.id === from.sectionId
      ? { ...s, fields: s.fields.filter((f) => f.id !== fieldId) }
      : s,
  );

  return {
    ...schema,
    sections: withoutField.map((s) => {
      if (s.id !== toSectionId) return s;
      const fields = [...s.fields];
      // Clamp: dropping past the end of a list is a normal gesture.
      fields.splice(Math.max(0, Math.min(toIndex, fields.length)), 0, field);
      return { ...s, fields };
    }),
  };
}

export function moveSectionTo(
  schema: FormSchema,
  sectionId: string,
  toIndex: number,
): FormSchema {
  const from = schema.sections.findIndex((s) => s.id === sectionId);
  if (from === -1) return schema;
  const sections = [...schema.sections];
  const [section] = sections.splice(from, 1);
  sections.splice(Math.max(0, Math.min(toIndex, sections.length)), 0, section);
  return { ...schema, sections };
}

export function addOption(schema: FormSchema, fieldId: string): FormSchema {
  return mapField(schema, fieldId, (f) =>
    "options" in f
      ? ({ ...f, options: [...f.options, { id: newOptionId(), label: "" }] } as Field)
      : f,
  );
}

export function updateOption(
  schema: FormSchema,
  fieldId: string,
  optionId: string,
  label: string,
): FormSchema {
  return mapField(schema, fieldId, (f) =>
    "options" in f
      ? ({
          ...f,
          options: f.options.map((o) => (o.id === optionId ? { ...o, label } : o)),
        } as Field)
      : f,
  );
}

export function removeOption(
  schema: FormSchema,
  fieldId: string,
  optionId: string,
): FormSchema {
  return mapField(schema, fieldId, (f) =>
    "options" in f
      ? ({ ...f, options: f.options.filter((o) => o.id !== optionId) } as Field)
      : f,
  );
}

function mapSection(
  schema: FormSchema,
  sectionId: string,
  fn: (s: Section) => Section,
): FormSchema {
  return {
    ...schema,
    sections: schema.sections.map((s) => (s.id === sectionId ? fn(s) : s)),
  };
}

function mapField(
  schema: FormSchema,
  fieldId: string,
  fn: (f: Field) => Field,
): FormSchema {
  return {
    ...schema,
    sections: schema.sections.map((s) => ({
      ...s,
      fields: s.fields.map((f) => (f.id === fieldId ? fn(f) : f)),
    })),
  };
}
