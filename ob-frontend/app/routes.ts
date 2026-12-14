// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),

  // Placeholder legal pages, linked from the landing footer. Replace
  // app/legal/*.html with your own before deploying.
  route("terms", "routes/terms.tsx"),
  route("privacy", "routes/privacy.tsx"),

  // Clerk's components handle their own sub-routing, so these must be splats.
  route("sign-in/*", "routes/sign-in.tsx"),
  route("sign-up/*", "routes/sign-up.tsx"),

  // The team-side application. Everything under here requires a signed-in Clerk
  // user with an active organization.
  route("app", "routes/app/layout.tsx", [
    index("routes/app/dashboard.tsx"),
    // Ask Forms: one chat with the agent, scoped to the organization
    // rather than to a form. `?form=<id>` only points it at a subject.
    route("ask", "routes/app/ask.tsx"),
    // Search: one page over two indexes, reached from the sidebar box. The URL
    // carries the whole query, so a result set is a link somebody can send.
    route("search", "routes/app/search.tsx"),
    route("forms", "routes/app/forms.tsx"),
    route("forms/:formId", "routes/app/builder.tsx"),
    route("forms/:formId/invites", "routes/app/invites.tsx"),
    route("forms/:formId/responses", "routes/app/responses.tsx"),
    route("forms/:formId/responses/:submissionId", "routes/app/response.tsx"),
    // The response analyst: a chat about one response, on its own screen so
    // the response page can put the participant's conversation beside the
    // answers instead.
    route(
      "forms/:formId/responses/:submissionId/analyst",
      "routes/app/response-analyst.tsx",
    ),
    route("forms/:formId/analytics", "routes/app/analytics.tsx"),
    route("submissions", "routes/app/submissions.tsx"),
    route("projects", "routes/app/projects.tsx"),
    route("projects/:projectId", "routes/app/board.tsx"),
    route("projects/:projectId/settings", "routes/app/project-settings.tsx"),
    route("team", "routes/app/team.tsx"),
    route("settings", "routes/app/settings.tsx"),
  ]),

  // Outside the app shell on purpose: the whole point of a preview is to see
  // what a participant sees, and the sidebar is the one thing they never do.
  // Still Clerk-gated -- it reads an unpublished draft.
  route("preview/:formId", "routes/preview/form.tsx"),

  // Participants authenticate with their own cookie, never Clerk, so these sit
  // deliberately OUTSIDE the protected tree above.
  //
  // `/f/:token` is the emailed link and stays a route of its own -- it is the
  // one page reached without a session. Everything after it hangs off `/f`,
  // where the layout reads the session once and the two views are siblings:
  // the form, and the assistant that fills it in. A static segment outranks a
  // dynamic one in React Router, so `/f/ai` is the assistant rather than an
  // invitation whose token is "ai" -- which a 43-character token could not be
  // in any case.
  route("f/:token", "routes/participant/landing.tsx"),
  // A public form's join link: ask for an invitation to your own address. Two
  // segments, so it can never be read as an invitation token.
  route("f/join/:formId", "routes/participant/join.tsx"),
  route("f", "routes/participant/layout.tsx", [
    index("routes/participant/fill.tsx"),
    route("ai", "routes/participant/ai.tsx"),
  ]),
] satisfies RouteConfig;
