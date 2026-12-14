// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { Form as RouterForm, Link, redirect, useNavigation, useSearchParams } from "react-router";
import { KanbanSquare, Plus } from "lucide-react";

import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "~/components/ui/sheet";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch, ApiError } from "~/lib/api.server";
import { cn } from "~/lib/utils";
import type { Project, ProjectSummary, ProjectTemplate } from "~/lib/types";
import { FormattedMessage, useIntl } from "react-intl";

import { intlFor } from "~/i18n";
import type { Route } from "./+types/projects";

export function meta({ matches }: Route.MetaArgs) {
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "projects.meta" }) }];
}

interface Data {
  projects: ProjectSummary[];
  templates: ProjectTemplate[];
}

async function load(
  fetch: <T>(path: string) => Promise<T>,
): Promise<Data> {
  const [projects, templates] = await Promise.all([
    fetch<{ projects: ProjectSummary[] }>("/api/projects"),
    fetch<{ templates: ProjectTemplate[] }>("/api/project-templates"),
  ]);
  return { projects: projects.projects, templates: templates.templates };
}

export async function loader(args: Route.LoaderArgs) {
  return load((path) => serverApiFetch(args, path));
}

export async function clientLoader() {
  return load((path) => clientApiFetch(path));
}
clientLoader.hydrate = false as const;

export async function action(args: Route.ActionArgs) {
  const data = await args.request.formData();
  const name = String(data.get("name") ?? "").trim();
  const templateId = String(data.get("template_id") ?? "");

  try {
    const { project } = await serverApiFetch<{ project: Project }>(args, "/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name,
        template_id: templateId === "" ? null : templateId,
      }),
    });
    return redirect(`/app/projects/${project.id}/settings`);
  } catch (error) {
    if (error instanceof ApiError) {
      // The service's own message is English prose and stays that way; only
      // the fallback is ours to translate.
      return { error: error.issues?.[0]?.message ?? null };
    }
    throw error;
  }
}

export const handle = {
  header: () => (
    <PageHeader title={<FormattedMessage id="projects.title" />}>
      <Button nativeButton={false} render={<Link to="?new=1" preventScrollReset />}>
        <Plus className="size-4" />
        <FormattedMessage id="projects.newBoard" />
      </Button>
    </PageHeader>
  ),
};

export default function Projects({ loaderData, actionData }: Route.ComponentProps) {
  const { projects, templates } = loaderData;
  const busy = useNavigation().state === "submitting";
  const intl = useIntl();

  // Creating a board is a once-a-quarter act and looking at the list is the
  // daily one, so the form lives behind a button rather than above the list it
  // was pushing off the screen. A successful create redirects, which unmounts
  // the sheet; a rejected one has to reopen it, or the message would appear
  // with nothing to correct.
  // `?new=1` rather than `useState`, so the button that opens this can live in
  // the app header -- which renders outside this component and so can reach no
  // state of it. Two things fall out for free: the sheet is linkable, and Back
  // closes it. It also retires the effect that used to reopen it after a
  // rejected create, because a failed POST leaves the URL, and so the sheet,
  // exactly as it was.
  const [searchParams, setSearchParams] = useSearchParams();
  const creating = searchParams.get("new") === "1";
  const failed = actionData != null && "error" in actionData;
  const setCreating = (open: boolean) =>
    setSearchParams(open ? { new: "1" } : {}, { replace: true, preventScrollReset: true });

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 pt-2 sm:px-8 pb-10">
      <p className="text-muted-foreground text-sm">
        <FormattedMessage id="projects.blurb" />
      </p>

      {projects.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="text-muted-foreground text-sm">
            <FormattedMessage id="projects.empty" />
          </p>
          <Button
            className="mt-4"
            variant="outline"
            nativeButton={false}
            render={<Link to="?new=1" preventScrollReset />}
          >
            <Plus className="size-4" />
            <FormattedMessage id="projects.newBoard" />
          </Button>
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {projects.map((project) => (
            <li key={project.id}>
              <Link
                to={`/app/projects/${project.id}`}
                className="hover:bg-accent/50 block rounded-lg border p-4 transition-colors"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-medium">{project.name}</p>
                    {project.description ? (
                      <p className="text-muted-foreground truncate text-sm">
                        {project.description}
                      </p>
                    ) : null}
                  </div>
                  <KanbanSquare className="text-muted-foreground size-4 shrink-0" />
                </div>
                <p className="text-muted-foreground mt-3 text-xs">
                  <FormattedMessage
                    id="projects.counts"
                    values={{ cards: project.cards, forms: project.forms }}
                  />
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>
              <FormattedMessage id="projects.newBoard" />
            </SheetTitle>
            <SheetDescription>
              <FormattedMessage id="projects.templateNote" />
            </SheetDescription>
          </SheetHeader>

          <RouterForm method="post" className="space-y-4 px-4 pb-6">
            <div className="space-y-2">
              <Label htmlFor="name">
                <FormattedMessage id="projects.name" />
              </Label>
              <Input
                id="name"
                name="name"
                required
                autoFocus
                placeholder={intl.formatMessage({ id: "projects.namePlaceholder" })}
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">
                <FormattedMessage id="projects.startFrom" />
              </legend>
              <div className="grid gap-2">
                <TemplateChoice
                  value=""
                  defaultChecked
                  title={intl.formatMessage({ id: "projects.emptyBoard.title" })}
                  detail={intl.formatMessage({ id: "projects.emptyBoard.detail" })}
                />
                {templates.map((template) => (
                  <TemplateChoice
                    key={template.id}
                    value={template.id}
                    title={template.name}
                    detail={template.description ?? ""}
                    stages={template.definition.stages.map((s) => s.name)}
                    builtIn={template.built_in}
                  />
                ))}
              </div>
            </fieldset>

            {failed ? (
              <p className="text-destructive text-sm">
                {actionData.error ?? <FormattedMessage id="projects.createFailed" />}
              </p>
            ) : null}

            <Button type="submit" disabled={busy} className="w-full">
              <Plus className="size-4" />
              <FormattedMessage id={busy ? "projects.creating" : "projects.create"} />
            </Button>
          </RouterForm>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function TemplateChoice({
  value,
  title,
  detail,
  stages,
  builtIn,
  defaultChecked,
}: {
  value: string;
  title: string;
  detail: string;
  stages?: string[];
  builtIn?: boolean;
  defaultChecked?: boolean;
}) {
  return (
    <label
      className={cn(
        "hover:bg-accent/50 flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors",
        "has-[input:checked]:border-primary has-[input:checked]:bg-accent/50",
      )}
    >
      <input
        type="radio"
        name="template_id"
        value={value}
        defaultChecked={defaultChecked}
        className="mt-1 size-4 shrink-0"
      />
      <span className="min-w-0 space-y-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          {title}
          {builtIn ? (
            <Badge variant="secondary" className="text-[10px]">
              <FormattedMessage id="projects.builtIn" />
            </Badge>
          ) : null}
        </span>
        {detail ? (
          <span className="text-muted-foreground block text-xs">{detail}</span>
        ) : null}
        {stages ? (
          <span className="text-muted-foreground block truncate text-xs">
            {stages.join(" → ")}
          </span>
        ) : null}
      </span>
    </label>
  );
}
