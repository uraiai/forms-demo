# Agent prompts

The role instructions for the three Urai agents in this product. Each file is
the whole prompt. Copy the file into the **Instructions** tab of the agent in
the Urai studio.

These are written for cost-effective models — Gemini 3.5 Flash Lite, Haiku, and
GPT-5.6 Luna. The style is deliberate: short sentences, active voice, one idea
per sentence, and a worked example for each common task. A small model follows
an example that it can copy. It does not follow prose that it must interpret.

Keep the prompts about role, scope and judgment. The Urai runtime already tells
the agent about `write`, `execute`, `final_answer` and `load_skill`. The library
already tells it about the API — `urai-forms-lib`'s `AGENT.md` is injected under
`# Available libraries`, and its `docs/llms.txt` after it. (The library is
checked out here as `ob-urai-lib/`.) Do not repeat
either one here. Repeat only the few rules that a small model drops.

## Cards

All three agents can put the page's own components in the chat -- a form, a
list of people, a question's answers, a board card. The library does the
sending (`ob.show.*`, `me.show.*`, and every write on its own), and `AGENT.md`
carries the catalogue, so a prompt names only the cards its page registers and
gives one example to copy.

| Agent | Page registers |
|---|---|
| Ask Forms | `FormCard`, `FormList`, `FormOutline`, `ResponseList`, `QuestionStats`, `BoardCard` |
| Response analyst | the same six |
| Form assistant | `Progress`, `AnswersSaved` |

A name the page does not register renders nothing and warns in the console. Add
a card to the page before any prompt mentions it.

## The three agents

| File | Agent | Where it runs | Widget token |
|---|---|---|---|
| `ask-forms.md` | Ask Forms | `/app/ask` | `URAI_WIDGET_TOKEN` |
| `participant-assistant.md` | Form assistant | `/f/ai` | `URAI_PARTICIPANT_WIDGET_TOKEN` |
| `response-analyst.md` | Response analyst | the panel on `/app/responses/…` | `URAI_RESPONSE_WIDGET_TOKEN` |

## `urai:knowledge`, and why no agent here has it

uraijs has a built-in `urai:knowledge` that lists, searches and **streams** the
text of documents — `knowledge.open(id).lines()` walks a 40 MB PDF in windows
the host chooses, so the model never holds any of it. `ob.search` cannot do
that; it returns ranked passages.

It resolves a capability the host mints per execution, scoped to the collections
that execution was granted: the ones attached to the agent, plus any the thread
declares. **None of the three agents here has either**, so the import throws
`urai:knowledge is not available to this execution`. Each prompt says so in one
line, because a model that does not know spends a step finding out — one did, in
testing.

For the response analyst that state is the whole design and must not change:
granting it a collection would hand a conversation about one applicant the
ability to read another's file. Verified twice against the live agent.

Attaching the form collections to **Ask Forms** is defensible — that page is
organization-wide, its member can open any of those files anyway, and there is
no per-person boundary to protect. It would also restore `search_documents`,
`list_documents` and `read_document` there. That is a product decision, not a
default; `ob-urai-lib/examples/read-documents.ts` shows the shape if you take it.

## Settings for each agent

All three are **Advanced** mode. All three need `urai-forms-lib` attached under
**Knowledge & Tools > Libraries**.

Set these on the **Security** tab of every agent:

- **Variables**: `{ "baseUrl": "https://<your ob-service host>" }`. The base URL
  must come from here and never from the widget. A visitor can edit a widget
  var, and a var-sourced host would point the bearer token at a machine that
  somebody else controls.
- **Network allowlist**: the ob-service host, and nothing else. This is the
  control that makes the line above true.
- **Step cap**: 12 to 15. These are chat widgets, and a reply must be quick.
- **Allowed secrets**: none. All three hold a session token from a var. Add
  `ONBOARDING_API_KEY` only for an unattended agent, and there is none today.

### Ask Forms

- Vars from the page: `session_token`, and `form_id` plus `form_title` when the
  user picked a form.
- Skill tags: `onboarding, forms, submissions, boards, search`.
- Collections: none.

Its prompt covers `ob.search.query`, which reads two indexes at once: form
definitions from the database, and what participants answered and uploaded from
the search index. The service scopes both to the caller's organization, so the
agent never passes an organization id to reach either.

### Form assistant

- Vars from the page: `session_token`, `form_title`, `editable`.
- Skill tags: `onboarding, participant`.
- Collections: none. This agent must not search documents.

### Response analyst

- Vars from the page: `session_token`, `form_id`, `form_title`, `submission_id`,
  `participant_email`.
- Tools: **no knowledge tools.** Do not add `search_documents`,
  `list_documents` or `read_document`, and attach no collections — a collection
  holds a whole form, and Urai offers those tools only when one is in scope, so
  declaring none removes them.
- Collections: **attach none**, and the page mounts none either.

  This is measured, not cautious. With the form's collection mounted and the
  model told to pass Urai's `path`, six runs across two models passed it zero
  times and one answer named a different applicant. The agent reads the person
  on screen through `ob.search.response(submissionId, …)` instead, which the
  service scopes.
- Skill tags: `onboarding, responses, documents, search`.

This agent holds two searches and its prompt keeps them apart.
`ob.search.response(submissionId, …)` is the person on screen.
`ob.search.passages(text, { formId })` reaches everyone who answered the form,
for when the user asks how this person compares. Both name the owner of every
row, so a comparison cannot attribute one applicant's file to another.

## Wiring the response analyst

The panel in `ob-frontend/app/components/submissions/knowledge-panel.tsx` runs
its own agent, behind `URAI_RESPONSE_WIDGET_TOKEN`. Where that variable is
unset the panel falls back to the Ask Forms widget, which is what it used
before this agent existed — same vars, same signed session token, so the only
difference is which prompt answers. That is what lets a deployment take this
one at a time rather than all at once.

To stand it up somewhere new:

1. Make the agent in the Urai studio with `response-analyst.md`, attaching no
   knowledge collections.
2. Make a widget for it and allow the app's origin.
3. Add `URAI_RESPONSE_WIDGET_TOKEN` to `.envrc` and to the deployment.

The frontend needs no change: `root.tsx` serves the token when it is set and
the panel prefers it.

See the main README for the credentials and the knowledge scope.

## Changing a prompt

Change the file here first, then paste it into the studio. The studio is the
live copy, so a change made only there is lost the next time somebody reads this
folder and trusts it.

When a rule applies to how the **library** is used, put it in
`urai-forms-lib`'s `AGENT.md` (`ob-urai-lib/AGENT.md`) instead. Every agent
reads that file, and one rule in one place beats three copies that drift.
