// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useState } from "react";
import {
  Form as RouterForm,
  Link,
  redirect,
  useNavigation,
  useRevalidator,
  useSearchParams,
} from "react-router";
import {
  Archive,
  ArchiveRestore,
  CalendarClock,
  FileText,
  MoreHorizontal,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "~/components/page-header";
import { SegmentedGroup, SegmentedLink } from "~/components/segmented";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "~/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Markdown } from "~/components/markdown";
import { apiFetch as clientApiFetch, ApiError } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import { cn } from "~/lib/utils";
import type { FormDetail, FormList, FormSummary } from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import { FORM_STATUS } from "~/i18n/labels";
import type { Route } from "./+types/forms";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "forms.meta" }) }];
}

// Archived forms come back on every load and are split apart below, so the two
// tabs can both carry a count without a second request. It is a handful of rows
// either way, and a tab that cannot say how many are behind it is worse.
export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<FormList>(args, "/api/forms?include_archived=true");
}

export async function clientLoader(_: Route.ClientLoaderArgs) {
  return clientApiFetch<FormList>("/api/forms?include_archived=true");
}
clientLoader.hydrate = false as const;

/**
 * Creating goes through a server action rather than a client fetch so the form
 * works without JavaScript, and so there is exactly one place that knows how to
 * authenticate a write.
 */
export async function action(args: Route.ActionArgs) {
  const title = String((await args.request.formData()).get("title") ?? "").trim();
  if (!title) {
    return { error: "forms.needTitle" as const };
  }

  const created = await serverApiFetch<FormDetail>(args, "/api/forms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });

  return redirect(`/app/forms/${created.form.id}`);
}

/**
 * The title and the create form belong in the app header rather than at the top
 * of the page: the shell already owns a 56px band, and drawing a second title
 * under it pushed the first card most of the way down the viewport.
 * `routes/app/layout.tsx` renders this beside the sidebar toggle.
 */
export const handle = {
  header: () => <FormsHeader />,
};

function FormsHeader() {
  const intl = useIntl();
  const navigation = useNavigation();
  const creating = navigation.formMethod === "POST";

  return (
    <PageHeader title={<FormattedMessage id="forms.title" />}>
      {/* `action` named explicitly. Rendered from the layout this form is in the
          layout route's context, so a bare `method="post"` would post there and
          find no action. */}
      <RouterForm method="post" action="/app/forms" className="flex items-center gap-2">
        <Input
          name="title"
          placeholder={intl.formatMessage({ id: "forms.newPlaceholder" })}
          aria-label={intl.formatMessage({ id: "forms.newLabel" })}
          className="h-8 w-28 sm:w-56"
        />
        {/* Icon-only on a phone. The label is what makes this button wide, and
            a bar that spends its width on "Create form" has none left for the
            name of the page you are on -- which is what happened: the title
            rendered as "F…". The `aria-label` is there either way. */}
        <Button
          type="submit"
          disabled={creating}
          aria-label={intl.formatMessage({ id: "forms.create" })}
        >
          <Plus className="size-4" />
          <span className="hidden sm:inline">
            <FormattedMessage id={creating ? "forms.creating" : "forms.create"} />
          </span>
        </Button>
      </RouterForm>
    </PageHeader>
  );
}

export default function Forms({ loaderData, actionData }: Route.ComponentProps) {
  const intl = useIntl();
  const [searchParams] = useSearchParams();

  const showingArchived = searchParams.get("archived") === "1";
  const active = loaderData.forms.filter((form) => form.archived_at === null);
  const archived = loaderData.forms.filter((form) => form.archived_at !== null);
  const shown = showingArchived ? archived : active;

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pt-2 sm:px-8 pb-10">
      {actionData?.error ? (
        <p className="text-sm text-destructive">
          <FormattedMessage id={actionData.error} />
        </p>
      ) : null}

      {/* Only once something has been archived: an "Archived (0)" tab on a
          fresh account is a question nobody asked. */}
      {archived.length > 0 ? (
        <SegmentedGroup>
          <SegmentedLink
            to="?"
            active={!showingArchived}
            count={active.length}
            label={intl.formatMessage({ id: "forms.filter.active" })}
          />
          <SegmentedLink
            to="?archived=1"
            active={showingArchived}
            count={archived.length}
            label={intl.formatMessage({ id: "forms.filter.archived" })}
          />
        </SegmentedGroup>
      ) : null}

      {shown.length === 0 ? (
        <Card className="mt-6">
          <CardContent className="flex flex-col items-center gap-2 py-14 text-center">
            <FileText className="size-6 text-muted-foreground" strokeWidth={1.5} />
            <p className="font-medium">
              <FormattedMessage
                id={showingArchived ? "forms.empty.archivedTitle" : "forms.empty.title"}
              />
            </p>
            <p className="text-sm text-muted-foreground">
              <FormattedMessage
                id={showingArchived ? "forms.empty.archivedBody" : "forms.empty.body"}
              />
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((form) => (
            <FormCard key={form.id} form={form} />
          ))}
        </div>
      )}
    </main>
  );
}

function FormCard({ form }: { form: FormSummary }) {
  const intl = useIntl();
  const revalidator = useRevalidator();
  const [busy, setBusy] = useState(false);
  // A draft version sitting alongside a published one means unpublished edits.
  const hasUnpublishedEdits = form.draft_version !== null && form.status === "published";

  const isArchived = form.archived_at !== null;

  /**
   * Archiving is the reversible half of the pair below: the form stops being
   * listed and stops being somewhere to work from, but the responses, the
   * version history and the invitations all stay exactly where they are.
   */
  async function setArchived(archived: boolean) {
    setBusy(true);
    try {
      await clientApiFetch(`/api/forms/${form.id}/archive`, {
        method: "POST",
        body: JSON.stringify({ archived }),
      });
      revalidator.revalidate();
    } catch {
      toast.error(
        intl.formatMessage({ id: archived ? "forms.archiveFailed" : "forms.restoreFailed" }),
      );
    } finally {
      setBusy(false);
    }
  }

  /**
   * Deleting is refused two different ways, and they are not the same kind of
   * refusal. Submissions are a wall: somebody's answers are the thing the form
   * exists for. Cards are a question, because they can be rebuilt from the
   * invitations -- only the notes written on them cannot.
   */
  async function remove() {
    const confirmed = window.confirm(
      intl.formatMessage({ id: "forms.deleteConfirm" }, { title: form.title }),
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      await clientApiFetch(`/api/forms/${form.id}`, { method: "DELETE" });
      revalidator.revalidate();
    } catch (error) {
      if (error instanceof ApiError && error.code === "form_has_submissions") {
        toast.error(
          intl.formatMessage(
            { id: "forms.deleteHasSubmissions" },
            { count: Number(error.details?.submissions ?? 0) },
          ),
        );
      } else if (error instanceof ApiError && error.code === "form_has_cards") {
        const cards = Number(error.details?.cards ?? 0);
        const notes = Number(error.details?.notes ?? 0);
        const alsoDiscard = window.confirm(
          intl.formatMessage({ id: "forms.deleteHasCards" }, { title: form.title, cards, notes }),
        );
        if (alsoDiscard) {
          try {
            await clientApiFetch(`/api/forms/${form.id}?discard_cards=true`, {
              method: "DELETE",
            });
            revalidator.revalidate();
          } catch {
            toast.error(intl.formatMessage({ id: "forms.deleteFailed" }));
          }
        }
      } else {
        toast.error(intl.formatMessage({ id: "forms.deleteFailed" }));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="group/form flex h-full flex-col transition-[box-shadow] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)]">
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <CardTitle className="text-base">
          <Link to={`/app/forms/${form.id}`} className="hover:underline">
            {/* `line-clamp-2` so a long title cannot stretch one grid cell. */}
            <span className="line-clamp-2">{form.title}</span>
          </Link>
        </CardTitle>

        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={busy}
            aria-label={intl.formatMessage({ id: "forms.actions" }, { title: form.title })}
            className="text-muted-foreground hover:bg-muted hover:text-foreground -mr-1 shrink-0 rounded p-0.5 opacity-0 transition-opacity group-hover/form:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
          >
            <MoreHorizontal className="size-4" strokeWidth={1.5} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuItem onClick={() => setArchived(!isArchived)}>
              {isArchived ? (
                <ArchiveRestore className="size-3.5" />
              ) : (
                <Archive className="size-3.5" />
              )}
              <FormattedMessage id={isArchived ? "forms.restore" : "forms.archive"} />
            </DropdownMenuItem>
            <DropdownMenuItem className="text-destructive" onClick={remove}>
              <Trash2 className="size-3.5" />
              <FormattedMessage id="forms.delete" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </CardHeader>

      <CardContent className="flex-1">
        {form.description ? (
          <Markdown teaser className="line-clamp-3 text-sm text-muted-foreground">
            {form.description}
          </Markdown>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            <FormattedMessage id="forms.noDescription" />
          </p>
        )}
        {form.closes_at ? (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
            <CalendarClock className="size-3.5" strokeWidth={1.5} />
            <span suppressHydrationWarning>
              <FormattedMessage
                id="forms.closes"
                values={{ date: intl.formatDate(form.closes_at, { dateStyle: "medium" }) }}
              />
            </span>
          </p>
        ) : null}
      </CardContent>

      <CardFooter className="flex flex-wrap items-center gap-2">
        <Badge variant={form.status === "published" ? "default" : "secondary"}>
          <FormattedMessage id={FORM_STATUS[form.status]} />
        </Badge>
        {isArchived ? (
          <Badge variant="outline">
            <FormattedMessage id="forms.archived" />
          </Badge>
        ) : null}
        {hasUnpublishedEdits ? (
          <Badge variant="outline">
            <FormattedMessage id="forms.unpublishedEdits" />
          </Badge>
        ) : null}
        <span className="ml-auto text-xs text-muted-foreground" suppressHydrationWarning>
          {intl.formatDate(form.updated_at, { dateStyle: "medium" })}
        </span>
      </CardFooter>
    </Card>
  );
}
