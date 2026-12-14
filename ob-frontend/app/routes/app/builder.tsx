// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Link, useRevalidator, useSearchParams } from "react-router";
import {
  DndContext,
  useDroppable,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  ArrowLeft,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  Plus,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";

import { Sortable } from "~/components/builder/sortable";

import { FieldPreview } from "~/components/builder/field-preview";
import {
  PropertiesPanel,
  type FormMeta,
  type Selection,
} from "~/components/builder/properties-panel";
import { AppHeaderBar } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardAction, CardContent, CardHeader } from "~/components/ui/card";
import { Markdown } from "~/components/markdown";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { ApiError, apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import { FIELD_KINDS, isQuestion, type FieldType } from "~/lib/field-kinds";
import * as edit from "~/lib/schema-edit";
import { cn } from "~/lib/utils";
import type { Field, FormDetail, FormSchema, SchemaIssue, Section } from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import { FIELD_KIND, FORM_STATUS } from "~/i18n/labels";
import type { Route } from "./+types/builder";

export function meta({ matches, loaderData }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [
    {
      title: loaderData
        ? intl.formatMessage({ id: "builder.meta" }, { title: loaderData.form.title })
        : intl.formatMessage({ id: "builder.metaFallback" }),
    },
  ];
}

export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<FormDetail>(args, `/api/forms/${args.params.formId}`);
}

export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  return clientApiFetch<FormDetail>(`/api/forms/${params.formId}`);
}
clientLoader.hydrate = false as const;

type SaveState =
  | { status: "idle" | "saving" | "saved" }
  | { status: "conflict" }
  | { status: "error"; message: string };

/**
 * The title here is the draft name as it is being typed and the status is a
 * live save indicator -- neither reachable from a `handle.header`, which
 * renders outside this component. So this route draws the app bar itself; the
 * layout stands down. See `components/page-header.tsx`.
 */
export const handle = { ownHeader: true };

export default function Builder({ loaderData, params }: Route.ComponentProps) {
  const intl = useIntl();
  const { form, draft, published_version } = loaderData;
  const revalidator = useRevalidator();

  // The document being edited is the draft if one exists, otherwise a copy of
  // the live version -- editing a published form starts from what is live.
  const [schema, setSchema] = useState<FormSchema>(
    () => draft?.schema ?? published_version?.schema ?? edit.emptySchema(),
  );
  const [revision, setRevision] = useState<number | null>(draft?.revision ?? null);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [issues, setIssues] = useState<SchemaIssue[]>([]);

  // Skip the autosave that would otherwise fire from the initial render.
  const dirty = useRef(false);
  const mutate = useCallback((next: FormSchema) => {
    dirty.current = true;
    setSchema(next);
  }, []);

  const [selection, setSelection] = useState<Selection>(null);
  const [collapsed, setCollapsed, collapsedLoaded] = useCollapsedSections(params.formId);

  /** Sections that no longer exist are dropped on every write, so the stored
   *  list never outgrows the form. */
  function setSectionCollapsed(ids: string[], value: boolean) {
    const next = new Set([...collapsed].filter((id) => schema.sections.some((s) => s.id === id)));
    for (const id of ids) value ? next.add(id) : next.delete(id);
    setCollapsed(next);
  }
  const allCollapsed =
    schema.sections.length > 0 && schema.sections.every((s) => collapsed.has(s.id));

  /**
   * `?field=<id>`: arrive with that question selected and on screen. It is how
   * a card in the chat links to "the question I just added".
   *
   * Read once and then removed (replace, not push). Nothing else about the
   * builder lives in the URL -- the selection is a click away from changing --
   * so leaving the param behind would make a reload, or the back button, snap
   * to a question the designer has long since moved on from. Removing it also
   * means a second link to the same question is a real change of URL, so it
   * selects again. An id the document does not have is dropped quietly: the
   * question may have been deleted since the link was made.
   */
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedField = searchParams.get("field");
  useEffect(() => {
    // Wait for the stored collapsed sections, or the question would be opened
    // here and folded away again by what storage says a moment later.
    if (!linkedField || !collapsedLoaded) return;
    const linked = edit.locateField(schema, linkedField);
    if (linked) {
      // A question in a collapsed section has nothing on screen to scroll to.
      if (collapsed.has(linked.sectionId)) setSectionCollapsed([linked.sectionId], false);
      setSelection({ kind: "field", id: linkedField });
      // After the render that marks it selected, so it scrolls to where the
      // ring is rather than to where it was.
      requestAnimationFrame(() =>
        document
          .getElementById(fieldDomId(linkedField))
          ?.scrollIntoView({ block: "center", behavior: "smooth" }),
      );
    }
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("field");
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
    // Keyed on the param (and on storage having been read), not the schema:
    // the schema is read as it stands when the link lands, and an edit
    // afterwards is not a reason to select anything again.
  }, [linkedField, collapsedLoaded]);

  // Title, description and the open/close window live on the `forms` row, so
  // they save through PATCH rather than the versioned draft PUT.
  const [meta, setMeta] = useState<FormMeta>({
    title: form.title,
    description: form.description,
    opens_at: form.opens_at,
    closes_at: form.closes_at,
  });
  const metaDirty = useRef(false);
  const patchMeta = useCallback((patch: Partial<FormMeta>) => {
    metaDirty.current = true;
    setMeta((current) => ({ ...current, ...patch }));
  }, []);

  useEffect(() => {
    if (!metaDirty.current) return;
    const timer = setTimeout(async () => {
      try {
        await clientApiFetch(`/api/forms/${params.formId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          // Sent whole, so clearing a deadline reaches the server as an explicit
          // null rather than a missing key.
          body: JSON.stringify(meta),
        });
      } catch (error) {
        toast.error(
          error instanceof ApiError && error.status === 422
            ? intl.formatMessage({ id: "builder.toast.needTitle" })
            : intl.formatMessage({ id: "builder.toast.detailsFailed" }),
        );
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [meta, params.formId]);

  useEffect(() => {
    if (!dirty.current || save.status === "conflict") return;

    const timer = setTimeout(async () => {
      setSave({ status: "saving" });
      try {
        const res = await clientApiFetch<{ draft: { revision: number; version: number } }>(
          `/api/forms/${params.formId}/draft`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            // Omitted when there is no draft yet: the save opens version N+1 and
            // there is nothing to conflict with.
            body: JSON.stringify({ schema, expected_revision: revision }),
          },
        );
        setRevision(res.draft.revision);
        setSave({ status: "saved" });
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          // Someone else saved while we were editing. Stop autosaving rather
          // than overwrite their work.
          setSave({ status: "conflict" });
        } else {
          setSave({
            status: "error",
            message: error instanceof Error ? error.message : intl.formatMessage({ id: "builder.toast.saveFailed" }),
          });
        }
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [schema, revision, params.formId, save.status]);

  async function publish() {
    setIssues([]);
    try {
      await clientApiFetch(`/api/forms/${params.formId}/publish`, { method: "POST" });
      toast.success(intl.formatMessage({ id: "builder.toast.published" }));
      setRevision(null);
      dirty.current = false;
      revalidator.revalidate();
    } catch (error) {
      if (error instanceof ApiError && error.status === 422 && error.issues) {
        setIssues(error.issues);
        toast.error(intl.formatMessage({ id: "builder.toast.notReady" }));
      } else {
        toast.error(error instanceof Error ? error.message : intl.formatMessage({ id: "builder.toast.publishFailed" }));
      }
    }
  }

  // Questions, not fields: a form of only text blocks has nothing to publish.
  const fieldCount = schema.sections.reduce((n, s) => n + s.fields.filter(isQuestion).length, 0);

  // A pointer distance threshold keeps a click from starting a drag, so a plain
  // click still selects. The keyboard sensor keeps reordering reachable without
  // a pointer.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [dragging, setDragging] = useState<{ label: string } | null>(null);

  function onDragStart(event: DragStartEvent) {
    const kind = event.active.data.current?.kind;
    if (kind === "section") {
      const s = schema.sections.find((x) => x.id === event.active.id);
      setDragging({ label: s?.title || intl.formatMessage({ id: "builder.section" }) });
    } else if (kind === "field") {
      const f = schema.sections.flatMap((x) => x.fields).find((x) => x.id === event.active.id);
      setDragging({ label: f?.label || intl.formatMessage({ id: "builder.untitledQuestion" }) });
    }
  }

  /**
   * Cross-section moves happen here rather than on drop, so the question
   * visibly lands in its new section while the pointer is still down.
   */
  function onDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over || active.data.current?.kind !== "field") return;

    const from = edit.locateField(schema, String(active.id));
    if (!from) return;

    const overSectionId =
      over.data.current?.kind === "field"
        ? edit.locateField(schema, String(over.id))?.sectionId
        : over.data.current?.kind === "section"
          ? String(over.id)
          : undefined;
    if (!overSectionId || overSectionId === from.sectionId) return;

    // Open a collapsed section the question is dragged into, or the card
    // being dragged would be unmounted mid-drag -- and the author would lose
    // sight of where it landed.
    if (collapsed.has(overSectionId)) setSectionCollapsed([overSectionId], false);

    const target = schema.sections.find((s) => s.id === overSectionId);
    const index =
      over.data.current?.kind === "field"
        ? (edit.locateField(schema, String(over.id))?.index ?? 0)
        : (target?.fields.length ?? 0);

    mutate(edit.moveFieldTo(schema, String(active.id), overSectionId, index));
  }

  function onDragEnd(event: DragEndEvent) {
    setDragging(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    if (active.data.current?.kind === "section") {
      const to = schema.sections.findIndex((s) => s.id === over.id);
      if (to !== -1) mutate(edit.moveSectionTo(schema, String(active.id), to));
      return;
    }
    if (active.data.current?.kind === "field") {
      const from = edit.locateField(schema, String(active.id));
      const to = edit.locateField(schema, String(over.id));
      if (from && to) mutate(edit.moveFieldTo(schema, String(active.id), to.sectionId, to.index));
    }
  }

  function addField(sectionId: string, type: FieldType) {
    const next = edit.addField(schema, sectionId, type);
    mutate(next);
    // Select what was just added, so the panel is already on it.
    const added = next.sections.find((s) => s.id === sectionId)?.fields.at(-1);
    if (added) setSelection({ kind: "field", id: added.id });
  }

  return (
    <div>
      <AppHeaderBar>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "builder.allForms" })}
          nativeButton={false}
          render={<Link to="/app/forms" />}
        >
          <ArrowLeft className="size-4" strokeWidth={1.5} />
        </Button>

        {/* What gives way, in order: the live-version note, then the title.
            `flex-1 min-w-0` lets this group take the slack and `truncate`
            spends it on the title -- but `min-w-24` stops the title being
            squeezed out of existence entirely, which is what happened when the
            actions were free to take every pixel. The form's name is the one
            thing on this bar that says which form you are editing. */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h1 className="font-heading min-w-24 truncate text-base font-semibold">
            {meta.title || intl.formatMessage({ id: "builder.untitledForm" })}
          </h1>
          <Badge
            className="hidden shrink-0 sm:inline-flex"
            variant={form.status === "published" ? "default" : "secondary"}
          >
            <FormattedMessage id={FORM_STATUS[form.status]} />
          </Badge>
          {published_version ? (
            <span className="hidden shrink-0 text-sm text-muted-foreground xl:inline">
              <FormattedMessage id="builder.live" values={{ version: published_version.version }} />
            </span>
          ) : null}
          {/* Muted and small, which it used to inherit from the paragraph it
              sat in. As a direct child of the bar it has to say so itself, or
              "Saved" arrives at the weight of the form's name. */}
          <span className="shrink-0 text-sm text-muted-foreground">
            <SaveIndicator state={save} />
          </span>
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-2">
          {/* A link, not a mode: the agent works across the whole
              organization, and this only tells it which form is on the
              designer's mind. It leaves the builder, which is also what keeps
              the canvas and the agent from writing this draft at once. */}
          <Button
            variant="outline"
            aria-label={intl.formatMessage({ id: "builder.ask" })}
            nativeButton={false}
            render={<Link to={`/app/ask?form=${params.formId}`} />}
          >
            <Sparkles className="size-4" />
            <span className="hidden sm:inline">
              <FormattedMessage id="builder.ask" />
            </span>
          </Button>
          {/* A plain anchor, not a Link: preview opens in its own tab so the
              builder keeps its place, and it reads the saved draft rather than
              anything held in this page's memory. */}
          <Button
            variant="outline"
            aria-label={intl.formatMessage({ id: "builder.preview" })}
            nativeButton={false}
            render={
              <a
                href={`/preview/${params.formId}`}
                target="_blank"
                rel="noreferrer"
              />
            }
          >
            <Eye className="size-4" />
            <span className="hidden sm:inline">
              <FormattedMessage id="builder.preview" />
            </span>
          </Button>
          <Button
            className="hidden xl:inline-flex"
            variant="outline"
            nativeButton={false}
            render={<Link to={`/app/forms/${params.formId}/invites`} />}
          >
            <FormattedMessage id="builder.invitations" />
          </Button>
          {/* Only once something is published: before that there is no version
              to have collected an answer against. */}
          {published_version ? (
            <Button
              className="hidden xl:inline-flex"
              variant="outline"
              nativeButton={false}
              render={<Link to={`/app/forms/${params.formId}/responses`} />}
            >
              <FormattedMessage id="builder.responses" />
            </Button>
          ) : null}
          <Button onClick={publish} disabled={fieldCount === 0}>
            <FormattedMessage id="builder.publish" />
          </Button>
        </div>
      </AppHeaderBar>

      {save.status === "conflict" ? (
        <Banner title="Someone else edited this form">
          <FormattedMessage id="builder.conflict.body" />
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => window.location.reload()}
          >
            <FormattedMessage id="common.reload" />
          </Button>
        </Banner>
      ) : null}

      {issues.length > 0 ? (
        <Banner title="Fix these before publishing">
          <ul className="mt-2 space-y-1">
            {issues.map((issue, i) => (
              <li key={i}>
                <code className="text-xs">{issue.path}</code> — {issue.message}
              </li>
            ))}
          </ul>
        </Banner>
      ) : null}

      <DndContext
        // A fixed id, or dnd-kit derives aria-describedby from a counter that
        // restarts on the server and again in the browser, and hydration sees
        // the attributes disagree.
        id="builder"
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        {/* Two columns where there is room, stacked where there is not. Below
            `lg` the 320px settings panel left the canvas about 70px wide, which
            is not a narrow editor -- it is an unusable one. */}
        <div className="flex flex-col lg:flex-row lg:items-start">
          {/* Canvas: the form as a participant will see it. Clicking anywhere
              that is not a question clears the selection. No fill of its own:
              the layout's indigo canvas is already the ground the white
              question cards stand on, and a second tint here ended wherever
              the form did, halfway down the page. */}
          <div
            className="min-w-0 flex-1 p-4 sm:p-8"
            onClick={() => setSelection(null)}
          >
            <div className="mx-auto max-w-2xl space-y-6">
              {/* The title is part of what a participant sees, so it belongs on
                  the canvas rather than hidden in a settings screen. */}
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  setSelection({ kind: "form" });
                }}
                className={cn(
                  "cursor-pointer rounded-md border bg-background p-6 transition-colors",
                  selection?.kind === "form"
                    ? "border-ring ring-2 ring-ring"
                    : "hover:border-foreground/20",
                )}
              >
                <h2 className="text-2xl font-semibold">
                  {meta.title || (
                    <span className="text-muted-foreground italic">
                      <FormattedMessage id="builder.untitledForm" />
                    </span>
                  )}
                </h2>
                {meta.description ? (
                  <Markdown className="mt-2 text-sm text-muted-foreground">{meta.description}</Markdown>
                ) : null}
                {meta.closes_at ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    <span suppressHydrationWarning>
                      <FormattedMessage
                        id="builder.closes"
                        values={{
                          date: intl.formatDate(meta.closes_at, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }),
                        }}
                      />
                    </span>
                  </p>
                ) : null}
              </div>

              {/* Only worth a control once there is more than one section to
                  fold away. */}
              {schema.sections.length > 1 ? (
                // Sits against the sections it folds rather than halfway
                // between cards. `space-y-6` puts its gap on each child's
                // bottom margin, so `mb-1` replaces that gap outright.
                <div className="-mt-3 mb-1 flex justify-end">
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSectionCollapsed(
                        schema.sections.map((s) => s.id),
                        !allCollapsed,
                      );
                    }}
                  >
                    {allCollapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
                    <FormattedMessage
                      id={allCollapsed ? "builder.expandAll" : "builder.collapseAll"}
                    />
                  </Button>
                </div>
              ) : null}

              <SortableContext
                items={schema.sections.map((s) => s.id)}
                strategy={verticalListSortingStrategy}
              >
                {schema.sections.map((section, i) => (
                  // A fragment, not a wrapper: the canvas spaces its direct
                  // children, and a box around each section would swallow that.
                  <Fragment key={section.id}>
                    {/* The page break is a checkbox on a section, but its
                        consequence lives between two of them -- without this
                        the author is choosing them blind. */}
                    {schema.pagination === "paged" && (i === 0 || !section.continues_page) ? (
                      <div className="text-muted-foreground flex items-center gap-3 pt-2 text-xs font-medium">
                        <span className="whitespace-nowrap">
                          <FormattedMessage
                            id="builder.page"
                            values={{ n: pageNumber(schema, i) }}
                          />
                        </span>
                        <span className="bg-border h-px w-full" />
                      </div>
                    ) : null}
                    <SectionCanvas
                      section={section}
                      schema={schema}
                      selection={selection}
                      onSelect={setSelection}
                      onAddField={addField}
                      collapsed={collapsed.has(section.id)}
                      onCollapsedChange={(value) => setSectionCollapsed([section.id], value)}
                    />
                  </Fragment>
                ))}
              </SortableContext>

              <Button
                variant="outline"
                onClick={(e) => {
                  e.stopPropagation();
                  mutate(edit.addSection(schema));
                }}
              >
                <Plus className="size-4" /> Add section
              </Button>
            </div>
          </div>

          {/* Capped to the viewport and scrolled internally. It is `sticky
              top-0`, so once the page header scrolls away this is exactly the
              visible height -- without the cap a question with many options
              pushed its own settings off the bottom with no way to reach them. */}
          {/* `lg:top-14`, not `top-0`: the app header is a sticky 56px bar, so
              a panel parked at the very top slides underneath it. */}
          <aside className="w-full border-t p-6 lg:sticky lg:top-14 lg:max-h-svh lg:w-80 lg:shrink-0 lg:self-start lg:overflow-y-auto lg:border-t-0 lg:border-l">
            <PropertiesPanel
              schema={schema}
              selection={selection}
              onChange={mutate}
              formMeta={meta}
              onFormMetaChange={patchMeta}
            />
          </aside>
        </div>

        {/* Follows the pointer so the row being moved stays legible while the
            list reflows underneath it. */}
        <DragOverlay>
          {dragging ? (
            <div className="rounded-md border bg-card px-3 py-2 text-sm shadow-lg">
              {dragging.label}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

/**
 * Which sections this viewer has collapsed on this form. A way of looking at
 * the form, not part of it -- so it is not in the schema, is not versioned,
 * and one designer folding a section does not fold it for anyone else.
 *
 * Kept in `localStorage` so a long form reopens the way it was left. Read
 * after mount, not during render: the server has no storage, and a first
 * render that differed from the server's would fail hydration. Storage can be
 * missing or throw (private windows, blocked site data), in which case every
 * section simply starts open.
 */
function useCollapsedSections(formId: string) {
  const key = `builder:collapsed:${formId}`;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "[]");
      setCollapsed(new Set(Array.isArray(stored) ? stored : []));
    } catch {
      setCollapsed(new Set());
    }
    setLoaded(true);
  }, [key]);

  const update = useCallback(
    (next: ReadonlySet<string>) => {
      setCollapsed(next);
      try {
        if (next.size) localStorage.setItem(key, JSON.stringify([...next]));
        else localStorage.removeItem(key);
      } catch {
        // Still collapsed for this visit; it just will not be remembered.
      }
    },
    [key],
  );

  return [collapsed, update, loaded] as const;
}

/** The canvas element for a question, which `?field=` scrolls to. */
function fieldDomId(fieldId: string): string {
  return `field-${fieldId}`;
}

/** Which page the section at `index` opens, counting from one. */
function pageNumber(schema: FormSchema, index: number): number {
  return schema.sections.slice(0, index + 1).filter((s, i) => i === 0 || !s.continues_page).length;
}

function Banner({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-8 mt-4 rounded-md border border-destructive/50 bg-destructive/5 p-4 text-sm">
      <p className="font-medium">{title}</p>
      <div className="mt-1 text-muted-foreground">{children}</div>
    </div>
  );
}

function SaveIndicator({ state }: { state: SaveState }) {
  switch (state.status) {
    case "saving":
      return (
        <span>
          <FormattedMessage id="common.saving" />
        </span>
      );
    case "saved":
      return (
        <span>
          <FormattedMessage id="common.saved" />
        </span>
      );
    case "conflict":
      return (
        <span className="text-destructive">
          <FormattedMessage id="common.notSaved" />
        </span>
      );
    case "error":
      return <span className="text-destructive">{state.message}</span>;
    default:
      return null;
  }
}

function SectionCanvas({
  section,
  schema,
  selection,
  onSelect,
  onAddField,
  collapsed,
  onCollapsedChange,
}: {
  section: Section;
  schema: FormSchema;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onAddField: (sectionId: string, type: FieldType) => void;
  /** Folded down to its title, for finding your way around a long form. Only
   *  the builder's view: the participant always sees the whole section. */
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}) {
  const intl = useIntl();
  const { setNodeRef: setDroppableRef } = useDroppable({
    id: section.id,
    data: { kind: "section" },
  });
  const selected = selection?.kind === "section" && selection.id === section.id;

  return (
    <Sortable id={section.id} data={{ kind: "section" }} handleLabel={intl.formatMessage({ id: "builder.reorderSection" }, { title: section.title || "" })}>
      <Card
        // Collapsed, the question list below is not rendered, so the whole
        // card is the drop target: a question dragged onto it moves in (and
        // `onDragOver` opens the section to show where it landed).
        ref={collapsed ? setDroppableRef : undefined}
        className={cn("cursor-pointer", selected && "ring-2 ring-ring")}
        onClick={(e) => {
          e.stopPropagation();
          onSelect({ kind: "section", id: section.id });
        }}
      >
        <CardHeader>
          <h2 className="text-lg font-medium">
            {section.title || <span className="text-muted-foreground italic">
                <FormattedMessage id="builder.untitledSection" />
              </span>}
          </h2>
          {collapsed ? (
            <p className="text-sm text-muted-foreground">
              <FormattedMessage
                id="builder.sectionSummary"
                values={{ n: section.fields.length }}
              />
            </p>
          ) : section.description ? (
            <Markdown className="text-sm text-muted-foreground">{section.description}</Markdown>
          ) : null}
          <CardAction>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-expanded={!collapsed}
              aria-controls={`section-body-${section.id}`}
              aria-label={intl.formatMessage(
                { id: collapsed ? "builder.expandSection" : "builder.collapseSection" },
                { title: section.title || intl.formatMessage({ id: "builder.untitledSection" }) },
              )}
              onClick={(e) => {
                // Folding a section is not selecting it.
                e.stopPropagation();
                onCollapsedChange(!collapsed);
              }}
              className="text-muted-foreground"
            >
              <ChevronDown
                className={cn("transition-transform duration-150", collapsed && "-rotate-90")}
              />
            </Button>
          </CardAction>
        </CardHeader>

        {collapsed ? null : (
          <CardContent id={`section-body-${section.id}`} className="space-y-3">
            <SortableContext
              items={section.fields.map((f) => f.id)}
              strategy={verticalListSortingStrategy}
            >
              {/* The section is itself a drop target, so a question can be dragged
                  into an empty one where there is no sibling to aim at. */}
              <div ref={setDroppableRef} className="space-y-3 empty:h-4">
                {section.fields.map((field) => (
                  <FieldCanvas
                    key={field.id}
                    field={field}
                    selected={selection?.kind === "field" && selection.id === field.id}
                    onSelect={() => onSelect({ kind: "field", id: field.id })}
                  />
                ))}
              </div>
            </SortableContext>

            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
                <Plus className="size-4" /> Add question
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {FIELD_KINDS.map((kind) => (
                  <DropdownMenuItem
                    key={kind.type}
                    onClick={() => onAddField(section.id, kind.type as FieldType)}
                  >
                    <FormattedMessage id={FIELD_KIND[kind.type]!} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </CardContent>
        )}
      </Card>
    </Sortable>
  );
}

function FieldCanvas({
  field,
  selected,
  onSelect,
}: {
  field: Field;
  selected: boolean;
  onSelect: () => void;
}) {
  const intl = useIntl();
  return (
    <Sortable id={field.id} data={{ kind: "field" }} handleLabel={intl.formatMessage(
        { id: "builder.reorderQuestion" },
        { label: field.label || intl.formatMessage({ id: "builder.untitledQuestion" }) },
      )}>
      <div
        id={fieldDomId(field.id)}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
        className={cn(
          // Clears the sticky 56px app header when scrolled to.
          "group relative scroll-mt-20 cursor-pointer rounded-md border bg-background p-4 transition-colors",
          selected ? "border-ring ring-2 ring-ring" : "hover:border-foreground/20",
        )}
      >
        {/* The preview is inert: clicks select the question rather than focusing
            a control the designer cannot usefully fill in. */}
        <div className="pointer-events-none">
          <FieldPreview field={field} />
        </div>
        <Badge
          variant="secondary"
          className="absolute top-2 right-2 opacity-0 transition-opacity group-hover:opacity-100"
        >
          <FormattedMessage id={FIELD_KIND[field.type]!} />
        </Badge>
      </div>
    </Sortable>
  );
}
