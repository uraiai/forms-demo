# Forms Demo

An example application built on the [Urai](https://docs.uraiai.com) platform:
the Urai chat SDK, the Knowledge API, and signed session tokens for chat
widgets.

Teams build forms, invite participants by email, and review what
comes back.

- `ob-service/` — Rust + axum + sqlx. Serves everything under `/api`.
- `ob-frontend/` — React Router v8 (framework mode), Tailwind v4, Clerk.

## Architecture

The browser talks to ob-service **directly**. Both processes sit on one origin:
vite proxies `/api` in development, and a reverse proxy does the same routing in
production (`/api/*` → ob-service, everything else → the React Router server).
That is what lets a route module fetch the same endpoint from a server `loader`
and a `clientLoader` without CORS.

Two credential trees, deliberately disjoint - no extractor accepts a
participant credential and a team one:

| Route tree | Credential | Extractor |
|---|---|---|
| `/api/*` | Clerk session JWT, from the `__session` cookie **or** `Authorization: Bearer`; **or** an agent session token; **or** an `ob_sk_` API key | `OrgCtx` |
| `/api/p/*` | participant cookie (slice 2) | `ParticipantCtx` |

Three credentials, two trees. The three on the first row all name an org and a
role, so a handler asking "which org, which role" gets the same answer whoever
is calling; `ctx.method` records which one it was, and `RequireHuman` is how the
credential-minting routes refuse the credentials they mint.

Both accepted forms on `/api/*` are the same Clerk JWT; only the transport
differs, and this is the split Clerk documents. The browser is same-origin, so it
just sends `__session` automatically - `clientLoader` does a plain
`fetch("/api/...")` with no token handling at all. A *server* `loader` has no
cookie jar, and the incoming `Cookie` header can lag a refresh that is going out
on `Set-Cookie`, so it mints a fresh token with `getToken()` and sends Bearer.

Because `/api` is cookie-authenticated, CSRF matters. The defence is Clerk's
`__session` being `SameSite=Lax`, which blocks cross-site POSTs. clerk-js only
downgrades that to `SameSite=None` when Clerk's server-side `partitioned_cookies`
flag is on, on a cloud-IDE preview host (`.replit.dev`, `.lovable.app`, `.v0.dev`
and friends), or inside a cross-origin iframe. If any of those becomes true here,
add an explicit `Sec-Fetch-Site` / `Origin` check to `OrgCtx`.

Clerk Organizations are the source of truth for tenancy. Postgres mirrors
`clerk_org_id` / `clerk_user_id` as text and owns no users or memberships.

## Running it

Postgres is expected on `localhost:15769` (a container
managed outside this repo). `.envrc` exports `DATABASE_URL`.

Mailpit catches outgoing email in development, and Garage stores attachments.
This machine's docker CLI has no compose plugin, so use the standalone binary:

```sh
docker-compose up -d      # not `docker compose`
```

Mailpit is SMTP on :1025 with its inbox at <http://localhost:8025> — every
invitation lands there instead of a real address. Garage is an S3 API on :3900;
it creates its bucket and access key from the environment in
`docker-compose.yml` on first boot, so there is nothing to run by hand. The
service refuses to start if it cannot reach the bucket.

`.envrc` exports `DATABASE_URL`, `CLERK_PUBLISHABLE_KEY` and
`CLERK_SECRET_KEY`, so run both processes under `direnv exec`:

```sh
# backend
cd ob-service && cargo sqlx migrate run
direnv exec . cargo run          # :8888

# frontend, in a second shell
direnv exec . pnpm dev           # :5787, proxying /api to :8888
```

Both sides must point at the same Clerk instance. Rather than making you keep
two variables in sync, ob-service **derives** its issuer from
`CLERK_PUBLISHABLE_KEY` (the key is just base64 of the Frontend API domain);
`CLERK_ISSUER` only exists to override that. On the frontend, Clerk reads
`VITE_CLERK_PUBLISHABLE_KEY` first and falls back to `CLERK_PUBLISHABLE_KEY`.

If the frontend starts *without* a publishable key it silently falls into
Clerk's **keyless mode**, provisioning a throwaway instance into
`ob-frontend/.clerk/` (gitignored) — which then disagrees with the backend and
401s everything. If you see that, the key isn't reaching the dev server.

## Working on it

```sh
cd ob-service  && cargo clippy --all-targets -- -D warnings && cargo sqlx prepare --check
cd ob-frontend && pnpm typecheck
```

`ob-service/.sqlx/` holds offline query data and **is** committed: the Docker
build has no database, so it builds with `SQLX_OFFLINE=true`. Re-run
`cargo sqlx prepare` whenever a query changes.

The form-schema TypeScript in `ob-frontend/app/lib/generated/` is produced from
the Rust types by ts-rs during `cargo test` (the export directory is set in
`ob-service/.cargo/config.toml`) and is committed so the frontend builds without
cargo. Regenerate with a **full** `cargo test` -- a filtered run only writes the
types in the modules it ran, leaving a partial file.

## Where this is

Slices 0-2 are done: the walking skeleton, forms and versioning, and the
participant loop.

The team-side nav is Dashboard, Forms, Submissions, Projects, Team and
Settings. The form
builder is a WYSIWYG canvas plus an inspector -- each question renders as the
control a participant will see, clicking one selects it, and questions and
sections reorder by drag, including between sections.

Forms carry an immutable linear version history. A whole-document draft save is
guarded by a `revision` token, publish projects `form_version_fields`, and
editing a published form opens version N+1 lazily on the next save.

A submission pins the version it was served, but an unfinished one **rolls
forward** onto the newest published version whenever that costs the participant
nothing -- every answer they have already given must still exist, take the same
kind of answer, and keep the options they picked. So republishing a label, a
condition or a page break reaches people already invited, while a participant
whose answer would be lost keeps the form they started. Submitted submissions
never move.

Participants are invited by email and never become Clerk users. The magic link
is read-only -- mail scanners prefetch URLs, so opening it neither consumes the
token nor marks the invitation opened; an explicit POST exchanges it for a
long-lived cookie session. Answers autosave as a jsonb draft and explode into
`submission_answers` at submit.

A form can also be made **public** from its invitations page, which gives it a
join link at `/f/join/:formId`. A public form is still not open to anyone who
has the link: the person enters an address and gets their own magic link by
email, so every participant has still proven they own an address, and
everything after that is an ordinary invitation, recorded as `source = 'self'`.
The join endpoint gives the same answer whether it created an invitation,
re-sent one (under Resend's rate limit), or sent nothing because the address
was revoked. So it can't be used to check who was invited, and it can't bring
back someone a member withdrew. The same page turns the **participant
assistant** on or off per form. Turning it off refuses the assistant's
credential on the participant's next request, even a token it already holds.
Both settings need the `FormAccessManage` capability, which only a person has:
the team-side agent reads what strangers wrote, so it must not be able to open a
form to strangers.

Responses are readable from the team side. `/app/forms/:id/responses` is a
table with one column per question, `/responses/:submissionId` shows one
person's answers against the version *they* were served, `/analytics` carries
the funnel, per-question distributions and drop-off, and `export.csv` is the
raw download. Questions are reconciled across versions by field and option
**id**, so renaming either keeps one column and one bar; a question a later
version dropped stays in the table, flagged, rather than losing its answers.

Participants can attach files to a `file` question. Bytes go through the
service rather than browser-to-store, so one place enforces the form's window,
the question's `accept` / size / count rules and the deployment's ceiling; the
store never needs to be reachable from a browser. Storage is the `object_store`
crate, so GCS or Azure is a builder change rather than a rewrite.

Projects are the team-side board for what happens *after* a submission. A
template is a reusable lane structure; a project instantiates one, and several
forms can feed it. A card is one invitation, created when somebody is invited
rather than when they submit. Three system statuses -- invited, in progress,
submitted -- move cards by themselves and can be hidden, renamed or combined
into one column; everything past that is a human drag, and the first such drag
pins the card so a later submit cannot yank it back out. Every move is logged,
including the ones the service makes itself, so the board's own funnel is a
query. That log answers how the *board* moves and is deliberately not the same
thing as the response-lifecycle funnel.

The signed-in app is available in English and French, chosen per member in
Settings and defaulting to the browser's `Accept-Language`. Only `/app` is
translated: the participant pages, the invitation email and sign-in stay English,
and so does anything a member *authored* -- a question's label reaches the
participant exactly as typed. Messages are ICU, through react-intl, and `fr.ts`
is typed against `en.ts` so a missing translation fails `pnpm typecheck` rather
than silently falling back. Note that French counts 0 as singular, which every
hand-rolled `n === 1` plural in this codebase used to get wrong.

Questions can be conditional. A field or a section carries a CEL `visible_if`, a
field can be `required_if`, and a form can carry cross-field rules with the
author's own message; fields and options take optional stable names so a
condition reads `answers.target_canada == "yes"` rather than naming opaque ids.
Expressions are evaluated **server-side only** and the browser is told the
result -- one evaluator means one deserializer, and a second would silently
disagree about `answers.n == 50`. A question logic did not ask is recorded per
submission, so analytics can say "not applicable" instead of counting it as
drop-off.

A long form can be **paged**. Pagination is opt-in per form and lives in the
version's schema, because a page break is section structure: a page is a run of
sections, and a section either opens one or continues the one before. The
participant gets a progress bar and Back/Next; navigation never blocks, so
submit stays the only gate, and its issues come back grouped by page with jump
links. Pages are computed in the browser from the hidden sets the server
already sends -- structure, not evaluation, so there is still one evaluator.

`/preview/:formId` is the builder's answer to "does this condition actually
fire?". It opens in its own tab, renders the **draft** with the participant's
own controls, and evaluates through the same service endpoint a participant
hits, so what it shows is what will happen. Nothing is stored: no submission, no
invitation, no participant session, and no submit button to imply otherwise.

An AI agent reaches all of this through `ob-urai-lib/`, a TypeScript library
published to the [Urai](https://docs.uraiai.com) platform and imported by an
agent as `urai:lib/urai/ob-urai-lib`. It is a separate git repository -- Urai
deploys by push -- so it is not part of this repository. The library resolves questions and
select options to their names, keeps the three answer states apart, and takes
its base URL and credential as constructor arguments rather than reading them
from the environment: what an agent is allowed to do rests on a token this
service minted and verifies, never on anything the browser sent.

**Search** is a box in the sidebar and a page at `/app/search`, over two indexes
that share nothing but the word typed into them: form titles and published
question labels come from Postgres, exact and current; what participants wrote
and uploaded comes from Urai, ranked and with a citation. They are never merged
into one list, because a ranking would have to break one of those two contracts.
The same endpoint narrows in place elsewhere — a form's responses table filters
to the people whose answers or files matched, and a project board filters to the
cards whose responses did, over the forms feeding *that* board and no others. A
card nobody has submitted to never matches: this searches what people wrote, not
who was asked.

**Ask Forms** is where that agent lives: `/app/ask`, in the top-level nav
beside Forms rather than inside any one of them. The credential it holds names
an organization and a role, never a form, so one conversation reaches every
form, its responses, the analytics and the boards -- "which of these forms is
losing people at the address question" is a question the chat can answer, and
"add a second reference to the contractor form" is a change it can make. The
picker in its header, and the `?form=` the builder links with, only tell the
agent which form somebody has in mind; they are context, not a boundary.
`URAI_WIDGET_TOKEN` turns the page on; without it the page explains itself and
does nothing.

Participants get an assistant of their own, as a second view beside the form:
`/f` and `/f/ai`, switched from one header. It is a second widget with a second agent
(`URAI_PARTICIPANT_WIDGET_TOKEN`), because it holds a third credential: a token
minted from the participant's own cookie that names their session and reaches
exactly one submission. It can explain the form and fill answers into their
draft -- which merge rather than replace, so it never erases what they are
typing -- and it cannot submit, sign out or touch an attachment, because those
routes refuse a machine credential outright. Submitting is theirs.

When a participant uploads a file, it also goes into a Urai **knowledge
collection** -- one per form, with each response in a folder named for its
submission id -- along with their answers rendered to Markdown at submit. The
chat beside the response on `/app/forms/:id/responses/:sid` answers from it, so
"does their scope of work mention the Ontario site" is answered with a citation.

That chat is its own agent, the **response analyst**, behind
`URAI_RESPONSE_WIDGET_TOKEN`; where that is unset it falls back to the Ask Forms
widget, which is what it used before the agent existed. It mounts **no**
collection, and that is the whole of how one response is kept apart from
another: a collection holds a whole form, and Urai offers `search_documents`,
`list_documents` and `read_document` only when one is in scope, so declaring
none removes them. The agent reaches the person on screen through
`ob.search.response(submissionId, text)`, which this service scopes. Scoping the
model has to remember is not scoping -- mounting the form's collection and
instructing it to pass a folder path was tried, and across six runs on two
models the path was never once passed and one answer named a different
applicant.

Urai reads PDF, Word, PowerPoint, Markdown and text and nothing else, so an
image or a spreadsheet is recorded `skipped` and the panel says which files it
could not read -- a reviewer who assumes the chat has seen everything is worse
off than one who knows it has not. Pushing happens in this service's one
background worker, off the participant's upload path: `URAI_API_KEY` is an
organization-wide secret and never leaves the process.

Still to come: reminders and lifecycle, an orphan-object sweep, and prod
topology.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). Source files carry an
SPDX header; `scripts/add-license-headers.sh` adds it to new ones, and
`scripts/add-license-headers.sh --check` lists any file still missing it.
