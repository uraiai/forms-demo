// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import type { Config } from "@react-router/dev/config";

export default {
  // Config options...
  // Server-side render by default, to enable SPA mode set this to `false`
  ssr: true,

  // Origins allowed to submit to a UI route's `action`. Without this every
  // `<Form method="post">` 400s in any deployed environment, and only there.
  //
  // React Router v8 compares the browser's `Origin` header against
  // `new URL(request.url).origin`. Behind a reverse proxy those differ by the
  // scheme alone: the proxy terminates TLS and forwards `X-Forwarded-Proto: https`, but
  // `@react-router/serve` never sets Express's `trust proxy`, so `req.protocol`
  // -- which is what the adapter builds `request.url` from -- stays `http`. A
  // same-origin POST from https://forms.example.com is therefore measured
  // against http://forms.example.com and read as cross-origin.
  //
  // Matching is on the host only, so naming the hosts sidesteps the scheme
  // mismatch. Set ALLOWED_ACTION_ORIGINS at build time to a comma-separated list
  // of host patterns, e.g. `**.example.com`; `**` matches one or more leading
  // labels, so one pattern covers staging and production from a single image.
  // It does not match a bare apex. The list is read at build time, so a new
  // domain needs a new image.
  //
  // The narrower fix is a custom server that sets `trust proxy`, which would
  // make `request.url` correct rather than working around it being wrong.
  allowedActionOrigins: (process.env.ALLOWED_ACTION_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
} satisfies Config;
