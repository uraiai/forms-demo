// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect } from "react";
import { Form as RouterForm, redirect, useNavigation } from "react-router";
import { useAuth, useUser } from "@clerk/react-router";
import { FormattedMessage, useIntl } from "react-intl";

import { PageHeader } from "~/components/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Separator } from "~/components/ui/separator";
import { intlFor, isLocale, LOCALES, LOCALE_NAMES, type Locale } from "~/i18n";
import { localeCookie } from "~/i18n/locale.server";
import { ROLE } from "~/i18n/labels";
import { apiFetch as clientApiFetch } from "~/lib/api";
import { apiFetch as serverApiFetch } from "~/lib/api.server";
import { cn } from "~/lib/utils";
import type { Me } from "~/lib/types";
import type { Route } from "./+types/settings";

export function meta({ matches }: Route.MetaArgs) {
  // `meta` runs outside the component tree, so there is no `IntlProvider` to
  // reach — the locale comes from root loader data instead.
  const intl = intlFor(matches[0]?.loaderData?.locale ?? "en");
  return [{ title: intl.formatMessage({ id: "settings.meta" }) }];
}

export async function loader(args: Route.LoaderArgs) {
  return serverApiFetch<Me>(args, "/api/me");
}

export async function clientLoader(_: Route.ClientLoaderArgs) {
  return clientApiFetch<Me>("/api/me");
}
clientLoader.hydrate = false as const;

/**
 * Writes the chosen language to the cookie the root loader reads.
 *
 * The redirect carries `Set-Cookie`, which React Router preserves across a
 * single-fetch redirect and treats as a signal to revalidate every loader —
 * including root's. So `<html lang>` and the whole tree update without an
 * explicit `revalidator.revalidate()`.
 */
export async function action({ request }: Route.ActionArgs) {
  const data = await request.formData();
  const choice = String(data.get("locale") ?? "");
  const locale: Locale = isLocale(choice) ? choice : "en";

  return redirect("/app/settings", {
    headers: { "Set-Cookie": await localeCookie.serialize(locale) },
  });
}

export const handle = {
  header: () => <PageHeader title={<FormattedMessage id="settings.title" />} />,
};

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { orgSlug } = useAuth();
  const intl = useIntl();
  const busy = useNavigation().state === "submitting";
  const active = intl.locale as Locale;

  useMirrorToClerk(active);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pt-2 sm:px-8 pb-10">

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">
            <FormattedMessage id="settings.org.title" />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Row label={intl.formatMessage({ id: "settings.org.name" })}>
            {orgSlug ?? loaderData.clerk_org_id}
          </Row>
          <Separator />
          <Row label={intl.formatMessage({ id: "settings.org.role" })}>
            <Badge variant={loaderData.role === "admin" ? "default" : "secondary"}>
              <FormattedMessage id={ROLE[loaderData.role]} />
            </Badge>
          </Row>
          <Separator />
          <Row label={intl.formatMessage({ id: "settings.org.activeForms" })}>
            {loaderData.active_form_count}
          </Row>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">
            <FormattedMessage id="settings.language.title" />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="text-muted-foreground">
            <FormattedMessage id="settings.language.body" />
          </p>
          <RouterForm method="post" className="flex flex-wrap items-center gap-2">
            {LOCALES.map((locale) => (
              <label
                key={locale}
                className={cn(
                  "cursor-pointer rounded-md border px-3 py-1.5 transition-colors",
                  "has-[input:checked]:border-primary has-[input:checked]:bg-accent/50",
                  "hover:bg-accent/50",
                )}
              >
                <input
                  type="radio"
                  name="locale"
                  value={locale}
                  defaultChecked={locale === active}
                  className="mr-2 size-3.5 align-middle"
                />
                {LOCALE_NAMES[locale]}
              </label>
            ))}
            <Button type="submit" size="sm" disabled={busy}>
              <FormattedMessage id="settings.language.save" />
            </Button>
          </RouterForm>
        </CardContent>
      </Card>

      {/* Named explicitly rather than shown as dead toggles: each of these is a
          decision already made in the plan but not yet built. */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">
            <FormattedMessage id="settings.notYet.title" />
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <FormattedMessage id="settings.notYet.sender" />
            </li>
            <li>
              <FormattedMessage id="settings.notYet.uploads" />
            </li>
            <li>
              <FormattedMessage id="settings.notYet.retention" />
            </li>
          </ul>
          <p className="mt-3">
            <FormattedMessage
              id="settings.manageUnder"
              values={{
                a: (chunks) => (
                  <span className="font-medium text-foreground">{chunks}</span>
                ),
              }}
            />
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

/**
 * Keeps the choice on the Clerk user so it follows them to another device.
 *
 * Deliberately write-only. An earlier design also *read* this back on mount and
 * adopted it when it disagreed with the cookie, which flaps: `updateMetadata`
 * is async, so for one round trip Clerk still reports the old value, the client
 * decides Clerk is authoritative and writes the old value back over the choice
 * the user just made. Instead the cookie always wins on the device that set it,
 * and another device picks the preference up server-side — see `resolveLocale`.
 *
 * `updateMetadata`, not `update({ unsafeMetadata })`, which Clerk deprecated.
 */
function useMirrorToClerk(locale: Locale) {
  const { isLoaded, user } = useUser();

  useEffect(() => {
    if (!isLoaded || !user) return;
    if (user.unsafeMetadata?.locale === locale) return;

    // A failure here costs cross-device sync, not the user's actual choice —
    // that already lives in the cookie — so it is logged, not surfaced.
    void user
      .updateMetadata({ unsafeMetadata: { locale } })
      .catch((error: unknown) => console.warn("could not save language to Clerk", error));
  }, [isLoaded, user, locale]);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{children}</span>
    </div>
  );
}
