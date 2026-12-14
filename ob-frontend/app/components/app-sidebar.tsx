// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate, useSearchParams } from "react-router";
import { FormattedMessage, useIntl } from "react-intl";
import { OrganizationSwitcher, UserButton } from "@clerk/react-router";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowRight,
  Clipboard,
  GripVertical,
  Inbox,
  LayoutDashboard,
  Pin,
  PinOff,
  Search,
  Settings,
  Sparkles,
  SquareKanban,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "~/components/ui/sidebar";
import { Input } from "~/components/ui/input";
import { apiFetch } from "~/lib/api";
import { searchable } from "~/lib/search";
import { cn } from "~/lib/utils";
import type { MessageId } from "~/i18n/labels";
import type { Form, NavData, NavForm, NavProject, NavSection } from "~/lib/types";

// Module scope, so the labels are message *ids* rather than text — the words
// are looked up per render, inside the provider.

/** Where the work happens. Everything here is one page, not a list of things. */
const PRIMARY = [
  { to: "/app", label: "nav.dashboard", icon: LayoutDashboard, end: true },
  { to: "/app/submissions", label: "nav.submissions", icon: Inbox, end: false },
  { to: "/app/ask", label: "nav.ask", icon: Sparkles, end: false },
] as const;

/** Administration. Sits at the bottom, away from what you use every hour. */
const SECONDARY = [
  { to: "/app/team", label: "nav.team", icon: Users, end: false },
  { to: "/app/settings", label: "nav.settings", icon: Settings, end: false },
] as const;

/**
 * One row of a pinnable section, with the two kinds flattened to the same
 * shape. Forms and projects differ by one field name and one route, and a
 * section that knows about both is one section rather than two near-copies.
 */
type Entry = {
  id: string;
  label: string;
  to: string;
  /** Forms only — drawn as the dot beside the row. */
  status?: Form["status"];
};

/** Which list a pin write addresses. Matches the path segment the API takes. */
type PinKind = "forms" | "projects";

/**
 * `{ ...nav, [kind]: section }`.
 *
 * The cast is TypeScript's limit rather than a looseness of ours: a spread with
 * a computed key widens that key to `string`, so the compiler cannot see that
 * `forms` was handed a form section. Every caller passes back a section it just
 * read out of the same `kind`.
 */
function withSection(
  nav: NavData,
  kind: PinKind,
  section: NavSection<NavForm | NavProject>,
): NavData {
  return { ...nav, [kind]: section } as NavData;
}

/**
 * The way into `/app/search`.
 *
 * A box rather than a keyboard shortcut, and a box rather than a nav link: a
 * link would be one click before anybody could start typing, and a shortcut
 * would be a thing to know before it could be used. The only chord this app
 * claims is the sidebar's own.
 *
 * It navigates rather than searching in place, because a result set with its
 * query in the URL is something somebody can send to a colleague. On the search
 * page itself the box mirrors what was searched, so the two never disagree
 * about what is on screen.
 */
function SidebarSearch() {
  const intl = useIntl();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onSearchPage = pathname === "/app/search";
  const searched = useSearchParams()[0].get("q") ?? "";

  const [typed, setTyped] = useState(onSearchPage ? searched : "");
  useEffect(() => {
    if (onSearchPage) setTyped(searched);
  }, [onSearchPage, searched]);

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        if (!searchable(typed)) return;
        navigate(`/app/search?q=${encodeURIComponent(typed.trim())}`);
      }}
      className="relative"
    >
      <Search
        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.5}
      />
      <Input
        type="search"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        placeholder={intl.formatMessage({ id: "nav.search" })}
        aria-label={intl.formatMessage({ id: "nav.search" })}
        className="h-9 border-sidebar-border bg-background/60 ps-8"
      />
    </form>
  );
}

export function AppSidebar({ nav }: { nav: NavData | null }) {
  const intl = useIntl();

  // Pinning, unpinning and reordering all apply here first and are written
  // afterwards: a sidebar that waits for a round trip before the row moves
  // makes a drag feel like it did not take.
  //
  // `local` is dropped the moment the loader brings new data -- adjusting state
  // during render rather than in an effect, so the stale list is never painted.
  // The write's own response seeds it back, which is why `PUT` returns the
  // whole sidebar: a pin costs one round trip and no revalidation of the page
  // beside it.
  const writes = useRef(0);
  const [loaded, setLoaded] = useState(nav);
  const [local, setLocal] = useState<NavData | null>(null);
  if (loaded !== nav) {
    setLoaded(nav);
    setLocal(null);
  }

  const shown = local ?? nav;

  const formEntry = (form: NavForm): Entry => ({
    id: form.id,
    label: form.title,
    to: `/app/forms/${form.id}`,
    status: form.status,
  });
  const projectEntry = (project: NavProject): Entry => ({
    id: project.id,
    label: project.name,
    to: `/app/projects/${project.id}`,
  });

  /**
   * Write one of the two pinned lists, whole.
   *
   * The unpinned row is not put back into `recent` here: where it lands depends
   * on how recently the org touched it, which is the server's answer and
   * arrives with the response a moment later.
   *
   * Only the newest write is allowed to answer. Two pins in quick succession
   * are two requests that can land out of order, and an older one's reply is a
   * list the member has already moved past -- it would paint the pin they just
   * added straight back out of the sidebar.
   */
  async function writePins(kind: PinKind, ids: string[], optimistic: NavData) {
    const ticket = (writes.current += 1);
    setLocal(optimistic);

    try {
      const fresh = await apiFetch<NavData>(`/api/nav/pins/${kind}`, {
        method: "PUT",
        body: JSON.stringify({ ids }),
      });
      if (ticket === writes.current) setLocal(fresh);
    } catch {
      if (ticket !== writes.current) return;
      setLocal(null);
      toast.error(intl.formatMessage({ id: "nav.pinFailed" }));
    }
  }

  function pinHandlers(kind: PinKind) {
    return {
      onPin(id: string) {
        if (!shown) return;
        const section = shown[kind];
        const entry = section.recent.find((item) => item.id === id);
        if (!entry) return;

        const pinned = [...section.pinned, entry];
        writePins(
          kind,
          pinned.map((item) => item.id),
          withSection(shown, kind, {
            pinned,
            recent: section.recent.filter((item) => item.id !== id),
          }),
        );
      },

      onUnpin(id: string) {
        if (!shown) return;
        const section = shown[kind];
        const pinned = section.pinned.filter((item) => item.id !== id);
        writePins(
          kind,
          pinned.map((item) => item.id),
          withSection(shown, kind, { ...section, pinned }),
        );
      },

      onReorder(ids: string[]) {
        if (!shown) return;
        const section = shown[kind];
        const byId = new Map(section.pinned.map((item) => [item.id, item]));
        const pinned = ids.map((id) => byId.get(id)!).filter(Boolean);
        writePins(kind, ids, withSection(shown, kind, { ...section, pinned }));
      },
    };
  }

  return (
    <Sidebar>
      <SidebarHeader className="gap-3 p-3">
        <span className="px-1 font-semibold">
          <FormattedMessage id="nav.brand" />
        </span>
        <OrganizationSwitcher afterSelectOrganizationUrl="/app" hidePersonal />
        <SidebarSearch />
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {PRIMARY.map((item) => (
                <TopLevelItem key={item.to} {...item} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <PinnableSection
          kind="forms"
          labelId="nav.forms"
          icon={Clipboard}
          indexTo="/app/forms"
          emptyId="nav.forms.empty"
          pinned={(shown?.forms.pinned ?? []).map(formEntry)}
          recent={(shown?.forms.recent ?? []).map(formEntry)}
          {...pinHandlers("forms")}
        />

        <PinnableSection
          kind="projects"
          labelId="nav.projects"
          icon={SquareKanban}
          indexTo="/app/projects"
          emptyId="nav.projects.empty"
          pinned={(shown?.projects.pinned ?? []).map(projectEntry)}
          recent={(shown?.projects.recent ?? []).map(projectEntry)}
          {...pinHandlers("projects")}
        />

        {/* `mt-auto` so administration sits against the footer however short
            the two sections above it turn out to be. */}
        <SidebarGroup className="mt-auto">
          <SidebarGroupContent>
            <SidebarMenu>
              {SECONDARY.map((item) => (
                <TopLevelItem key={item.to} {...item} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="p-3">
        <UserButton showName />
      </SidebarFooter>
    </Sidebar>
  );
}

/**
 * A destination, as opposed to a thing. Dashboard and Settings are these;
 * a form is not.
 */
function TopLevelItem({
  to,
  label,
  icon: Icon,
  end,
}: {
  to: string;
  label: MessageId;
  icon: typeof LayoutDashboard;
  end: boolean;
}) {
  return (
    <SidebarMenuItem>
      {/* `end` on Dashboard only, so /app/forms does not also light up the
          /app entry. */}
      <NavLink to={to} end={end}>
        {({ isActive }) => (
          /* Selected goes darker than hover rather than lifting to a white
             surface: on an indigo gradient a white chip is the brightest thing
             in the pane, and the highlight should be the deepest. The two
             layers are far enough apart (10% vs 16% indigo-900) to tell apart.
             `1.5` stroke to match the weight of the label beside it --
             lucide's 2px default reads bolder than the text it sits with. */
          <SidebarMenuButton
            isActive={isActive}
            render={<span />}
            className="transition-[background-color,box-shadow,color] duration-150 ease-out data-active:bg-sidebar-selected data-active:text-sidebar-accent-foreground"
          >
            <Icon className="size-4" strokeWidth={1.5} />
            <FormattedMessage id={label} />
          </SidebarMenuButton>
        )}
      </NavLink>
    </SidebarMenuItem>
  );
}

/**
 * A section of *things*: the ones this member pinned, then the ones the org
 * touched most recently.
 *
 * The two lists are drawn as one run of rows with no "Pinned" heading over the
 * first — a heading for two items costs more vertical space than it explains,
 * and the pin icon beside a row already says which list it is in. A hairline
 * separates them when both have rows.
 */
function PinnableSection({
  kind,
  labelId,
  icon: Icon,
  indexTo,
  emptyId,
  pinned,
  recent,
  onPin,
  onUnpin,
  onReorder,
}: {
  kind: PinKind;
  labelId: MessageId;
  icon: typeof LayoutDashboard;
  indexTo: string;
  emptyId: MessageId;
  pinned: Entry[];
  recent: Entry[];
  onPin: (id: string) => void;
  onUnpin: (id: string) => void;
  onReorder: (ids: string[]) => void;
}) {
  // Distance rather than an immediate grab, so a click on a row still
  // navigates. The keyboard sensor keeps reordering reachable without a
  // pointer: focus a handle, space, arrows, space.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const ids = pinned.map((entry) => entry.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from === -1 || to === -1) return;

    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onReorder(ids);
  }

  return (
    <SidebarGroup className="py-1">
      {/* The label is the way to the full list. A section header that is also a
          link saves a row, and "Forms" pointing at the forms page is the least
          surprising thing it could do. */}
      {/* The styling goes on `className` here rather than on the `NavLink`:
          `useRender` passes the component's own className to the rendered
          element and drops the element's, so classes written on the link never
          arrive. `aria-current` rather than a `data-active` prop for the same
          reason it is `NavLink` doing the rendering -- the attribute lands on
          this element, and the label is the only thing in the section that can
          *be* the current page. */}
      {/* `text-sm` rather than the component's `text-xs`, and its own
          `[&>svg]:size-4` left alone: at the same size and weight as the rows
          above, a section header lines up with them instead of reading as a
          different kind of thing set in smaller type. Muted colour is what
          keeps it a heading. */}
      <SidebarGroupLabel
        className="group/label gap-2 text-sm hover:text-sidebar-foreground aria-[current=page]:font-semibold aria-[current=page]:text-sidebar-foreground"
        render={<NavLink to={indexTo} end className="" />}
      >
        <Icon strokeWidth={1.5} aria-hidden />
        <FormattedMessage id={labelId} />
        <ArrowRight
          className="opacity-0 transition-opacity group-hover/label:opacity-100"
          strokeWidth={1.5}
          aria-hidden
        />
      </SidebarGroupLabel>

      <SidebarGroupContent>
        {pinned.length === 0 && recent.length === 0 ? (
          <p className="px-2 py-1 text-xs text-sidebar-foreground/50">
            <FormattedMessage id={emptyId} />
          </p>
        ) : (
          <SidebarMenu>
            <DndContext
              // A fixed id, or dnd-kit derives `aria-describedby` from a counter
              // that restarts on the server and again in the browser, and
              // hydration sees the attributes disagree.
              id={`pins-${kind}`}
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={onDragEnd}
            >
              <SortableContext
                items={pinned.map((entry) => entry.id)}
                strategy={verticalListSortingStrategy}
              >
                {pinned.map((entry) => (
                  <PinnedRow key={entry.id} entry={entry} onUnpin={onUnpin} />
                ))}
              </SortableContext>
            </DndContext>

            {pinned.length > 0 && recent.length > 0 ? (
              <li aria-hidden className="mx-2 my-1 border-t border-sidebar-border/60" />
            ) : null}

            {recent.map((entry) => (
              <EntryRow key={entry.id} entry={entry} action={<PinAction entry={entry} onPin={onPin} />} />
            ))}
          </SidebarMenu>
        )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** A pinned row: the same row, plus a drag handle and a way back out. */
function PinnedRow({ entry, onUnpin }: { entry: Entry; onUnpin: (id: string) => void }) {
  const intl = useIntl();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: entry.id });

  return (
    <EntryRow
      entry={entry}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "z-10 opacity-60")}
      // Two actions, so the row's text has to stop further left than the one
      // action `SidebarMenuButton` pads for.
      actionWidth="pr-14"
      action={
        <>
          <button
            type="button"
            ref={setActivatorNodeRef}
            aria-label={intl.formatMessage({ id: "nav.reorder" }, { title: entry.label })}
            className="flex size-5 cursor-grab touch-none items-center justify-center rounded text-sidebar-foreground/50 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none active:cursor-grabbing"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-3.5" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => onUnpin(entry.id)}
            aria-label={intl.formatMessage({ id: "nav.unpin" }, { title: entry.label })}
            className="flex size-5 items-center justify-center rounded text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
          >
            <PinOff className="size-3.5" strokeWidth={1.5} />
          </button>
        </>
      }
    />
  );
}

function PinAction({ entry, onPin }: { entry: Entry; onPin: (id: string) => void }) {
  const intl = useIntl();

  return (
    <button
      type="button"
      onClick={() => onPin(entry.id)}
      aria-label={intl.formatMessage({ id: "nav.pin" }, { title: entry.label })}
      className="flex size-5 items-center justify-center rounded text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
    >
      <Pin className="size-3.5" strokeWidth={1.5} />
    </button>
  );
}

/**
 * One thing in a section.
 *
 * The actions sit *beside* the link rather than inside it: a button inside an
 * anchor is neither valid HTML nor operable with a keyboard, and these two have
 * nothing to do with following the link. They are hidden until the row is
 * hovered or something inside it has focus — on a pointer, at least. Below `md`
 * the sidebar is a sheet on a touchscreen, where there is no hover to wait for
 * and so they stay put.
 */
function EntryRow({
  entry,
  action,
  actionWidth = "pr-8",
  className,
  ref,
  style,
}: {
  entry: Entry;
  action: React.ReactNode;
  actionWidth?: string;
  className?: string;
  ref?: React.Ref<HTMLLIElement>;
  style?: React.CSSProperties;
}) {
  return (
    <SidebarMenuItem ref={ref} style={style} className={cn("group/row", className)}>
      <NavLink to={entry.to}>
        {({ isActive }) => (
          <SidebarMenuButton
            isActive={isActive}
            size="sm"
            render={<span />}
            className={cn(
              "transition-[background-color,box-shadow,color] duration-150 ease-out data-active:bg-sidebar-selected data-active:text-sidebar-accent-foreground",
              actionWidth,
            )}
          >
            {entry.status ? <StatusDot status={entry.status} /> : null}
            <span className="truncate">{entry.label}</span>
          </SidebarMenuButton>
        )}
      </NavLink>

      <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 group-focus-within/row:opacity-100 group-hover/row:opacity-100 md:opacity-0">
        {action}
      </div>
    </SidebarMenuItem>
  );
}

/**
 * Published, draft, closed — as a 6px dot rather than a word, because the word
 * is as wide as the title beside it.
 *
 * Hollow for a draft: nothing has been published, so nothing is filled in. It
 * is decoration for a distinction the forms page states properly, hence
 * `aria-hidden` rather than a label nobody asked to hear.
 */
function StatusDot({ status }: { status: Form["status"] }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status === "published" && "bg-primary",
        status === "draft" && "border border-sidebar-foreground/50",
        status === "closed" && "bg-sidebar-foreground/30",
      )}
    />
  );
}
