// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { CheckCircle2 } from "lucide-react";

import { FieldInput } from "~/components/participant/field-input";
import {
  IssueSummary,
  issuesByField,
} from "~/components/participant/issue-summary";
import {
  PageNav,
  PageProgress,
  usePageHeading,
  usePager,
} from "~/components/participant/pager";
import { pageOfField, questionDomId, type Page } from "~/lib/pages";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Markdown } from "~/components/markdown";
import { ApiError, apiFetch } from "~/lib/api";
import { fileIndex } from "~/lib/files";
import type {
  Answer,
  Attachment,
  FormLogic,
  ParticipantForm,
  SchemaIssue,
} from "~/lib/types";
import { useParticipantForm } from "./layout";
import type { Route } from "./+types/fill";

export function meta({ matches }: Route.MetaArgs) {
  const parent = matches.find(
    (match) => match?.id === "routes/participant/layout",
  );
  const title = (
    parent?.loaderData as { form?: { form_title?: string } } | undefined
  )?.form?.form_title;
  return [{ title: title ?? "Your form" }];
}

type Save =
  | { status: "idle" | "saving" | "saved" }
  | { status: "error"; message: string };

/**
 * The session is read once, by the layout, and both views take it from there --
 * so switching to the assistant and back is one request rather than two, and the
 * header can never disagree with the form underneath it.
 */
export default function Fill() {
  return <FillForm data={useParticipantForm()} />;
}

function FillForm({ data }: { data: ParticipantForm }) {
  const loaderData = data;
  const {
    schema,
    form_title,
    email,
    editable,
    closes_at,
    watched,
    resume_page,
    description,
  } = loaderData;

  const [answers, setAnswers] = useState<Record<string, Answer>>(
    loaderData.answers,
  );
  // What conditional logic decided, always from the server. The browser never
  // evaluates: one evaluator means one deserializer, and two would silently
  // disagree on `answers.n == 50`.
  const [logic, setLogic] = useState<FormLogic>(loaderData.logic);
  const hidden = useMemo(() => new Set(logic.hidden), [logic.hidden]);
  const hiddenSections = useMemo(
    () => new Set(logic.hidden_sections),
    [logic.hidden_sections],
  );
  const alsoRequired = useMemo(() => new Set(logic.required), [logic.required]);
  // Answers some condition reads. Changing one is worth a round trip now
  // rather than in 800ms, or a radio that reveals six questions feels broken.
  const structural = useMemo(() => new Set(watched), [watched]);
  const [urgent, setUrgent] = useState(false);
  // File answers store attachment ids; this is what turns them back into names.
  // The upload endpoint returns the row it created, so this stays in step
  // without re-fetching the form.
  const [attachments, setAttachments] = useState(() =>
    fileIndex(loaderData.attachments),
  );
  const [save, setSave] = useState<Save>({ status: "idle" });
  const [issues, setIssues] = useState<SchemaIssue[]>([]);
  const [submitted, setSubmitted] = useState(loaderData.status === "submitted");

  const pager = usePager(schema, hidden, hiddenSections, resume_page);
  const headingRef = usePageHeading(pager.currentId);

  /**
   * `/f?q=<fieldId>`: open on that question. The assistant's cards link here
   * ("go to this question"), and they live on `/f/ai`, so the form is mounted
   * fresh for each one.
   *
   * The param is left in the URL rather than stripped. The layout re-reads the
   * session on every navigation by design, so removing it would cost a server
   * round trip to tidy a URL; and a reload landing back on the same question is
   * the least surprising thing a reload could do. A question conditional logic
   * is hiding has no page to turn to, so that falls back to the ordinary resume.
   */
  const [searchParams] = useSearchParams();
  const linkedQuestion = searchParams.get("q");
  const [focusQuestion, setFocusQuestion] = useState<string | null>(null);
  useEffect(() => {
    if (!linkedQuestion || hidden.has(linkedQuestion)) return;
    const page = pageOfField(pager.shown, linkedQuestion);
    if (!page) return;
    pager.goTo(page.id);
    setFocusQuestion(linkedQuestion);
    // Keyed on the param alone: an answer that later changes the page list is
    // not a reason to jump back.
  }, [linkedQuestion]);

  // Runs after the render that shows the page, and after `usePageHeading` has
  // put focus on its heading -- effects run in order, so this one wins.
  useEffect(() => {
    if (!focusQuestion) return;
    const element = document.getElementById(questionDomId(focusQuestion));
    if (!element) return;
    element.scrollIntoView({ block: "center" });
    element
      .querySelector<HTMLElement>(
        "input:not([type=hidden]), textarea, button, [role=radio], [role=checkbox]",
      )
      ?.focus({ preventScroll: true });
    setFocusQuestion(null);
  }, [focusQuestion, pager.currentId]);
  // A move that is waiting on the save which decides what the next page holds.
  const [pendingMove, setPendingMove] = useState<{
    from: string;
    delta: number;
  } | null>(null);

  const dirty = useRef(false);
  // Unlike `dirty`, this clears: it answers "is there a change the server has
  // not seen", which is what Next has to wait for. The counter is what keeps
  // that honest -- a change made *while* a save is in flight must not be
  // cleared by that save's reply.
  const [unsaved, setUnsaved] = useState(false);
  const changes = useRef(0);

  const setAnswer = useCallback((fieldId: string, next: Answer | undefined) => {
    dirty.current = true;
    changes.current += 1;
    setUnsaved(true);
    if (structural.has(fieldId)) setUrgent(true);
    setAnswers((current) => {
      const copy = { ...current };
      // Clearing a field removes the key entirely: a skip is an absence, not a
      // null, and that is what keeps "how many answered this" honest.
      if (next === undefined) delete copy[fieldId];
      else copy[fieldId] = next;
      return copy;
    });
  }, []);

  // Only a paged form has somewhere to come back to, so only a paged form
  // sends one; the server coalesces, so a null never erases a real hint.
  const paged = schema.pagination === "paged";
  const pagerPage = useRef<string | null>(null);
  useEffect(() => {
    pagerPage.current = paged ? pager.currentId : null;
  }, [paged, pager.currentId]);
  // The last page the server was told about, so turning a page saves the hint
  // even when nothing on it was answered.
  const savedPage = useRef<string | null>(resume_page ?? null);

  /**
   * Back and Next.
   *
   * Moving on from a page that gates what comes after it waits out the save it
   * was about to make anyway -- `watched` is exactly the set of answers some
   * condition reads -- so the next page is drawn from a fresh hidden set
   * rather than flickering a moment later. Every other move is instant.
   */
  function move(delta: number) {
    const from = pager.currentId;
    if (!from) return;
    if (delta > 0 && unsaved && pageIsWatched(pager.current, structural)) {
      setUrgent(true);
      setPendingMove({ from, delta });
      return;
    }
    pager.goRelative(delta, from);
  }

  useEffect(() => {
    if (!pendingMove) return;
    if (save.status === "saving") return;
    // A failed save must not strand them mid-form: the answers are still held
    // here and the next save carries them, so the move goes ahead on whatever
    // logic we have.
    if (unsaved && save.status !== "error") return;
    pager.goRelative(pendingMove.delta, pendingMove.from);
    setPendingMove(null);
  }, [pendingMove, save.status, unsaved, pager]);

  const changeAttachments = useCallback(
    ({ added, removed }: { added?: Attachment; removed?: string }) => {
      setAttachments((current) => {
        const next = new Map(current);
        if (added) next.set(added.id, added);
        if (removed) next.delete(removed);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    // A page turn is worth the same round trip an answer is: without it,
    // somebody who reads a page and closes the tab reopens on the page before.
    const movedPage =
      paged && editable && pagerPage.current !== savedPage.current;
    if ((!dirty.current && !movedPage) || submitted) return;

    const timer = setTimeout(
      async () => {
        const sentAt = changes.current;
        const sentPage = pagerPage.current;
        setSave({ status: "saving" });
        try {
          // The save response carries the recomputed visibility. It is the same
          // round trip the page already made, and the same evaluation that will
          // be authoritative at submit, so the two cannot drift.
          const result = await apiFetch<{ logic: FormLogic }>(
            "/api/p/answers",
            {
              method: "PUT",
              // The page goes with the answers rather than in a call of its own:
              // it is a hint about where to reopen, and this is already the round
              // trip being made.
              body: JSON.stringify({ answers, page: sentPage }),
            },
          );
          setLogic(result.logic);
          setUrgent(false);
          savedPage.current = sentPage;
          // Only if nothing was typed while this was in flight; that change is
          // still unsaved, and Next has to keep waiting for it.
          if (changes.current === sentAt) setUnsaved(false);
          setSave({ status: "saved" });
        } catch (error) {
          const closed = error instanceof ApiError && error.status === 409;
          setSave({
            status: "error",
            // A 422 is not transient: retrying sends the same map and fails the
            // same way, so promising a retry would be a lie the participant
            // watches for twenty minutes.
            message: closed
              ? "This form has closed, so your answer was not saved."
              : error instanceof ApiError && error.status === 422
                ? "Something in this form was not accepted, so your last change was not saved."
                : "Could not save just now — we will retry as you type.",
          });
        }
      },
      urgent ? 0 : 800,
    );
    return () => clearTimeout(timer);
  }, [answers, submitted, urgent, paged, editable, pager.currentId]);

  /**
   * Save whatever is pending when this view goes away.
   *
   * The autosave is an 800 ms debounce, and switching to the assistant unmounts
   * this route -- which clears that timer. Somebody who types an answer and then
   * immediately asks for help would otherwise watch it vanish. The ref is what
   * lets a cleanup that runs once read the *latest* values rather than the ones
   * captured when the effect was set up.
   *
   * Deliberately not awaited: a `fetch` already in flight outlives the
   * component, and there is nothing left on screen to report a failure to. The
   * next mount re-reads from the server either way.
   */
  const latest = useRef({ answers, page: null as string | null, submitted });
  useEffect(() => {
    latest.current = { answers, page: pagerPage.current, submitted };
  });

  useEffect(
    () => () => {
      if (!dirty.current || latest.current.submitted) return;
      void apiFetch("/api/p/answers", {
        method: "PUT",
        body: JSON.stringify({
          answers: latest.current.answers,
          page: latest.current.page,
        }),
      }).catch(() => {});
    },
    [],
  );

  async function submit() {
    setIssues([]);
    try {
      await apiFetch("/api/p/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      setSubmitted(true);
      window.scrollTo({ top: 0 });
    } catch (error) {
      if (error instanceof ApiError && error.status === 422 && error.issues) {
        setIssues(error.issues);
      } else if (error instanceof ApiError && error.status === 409) {
        setIssues([
          { path: "/", message: "This form is no longer accepting responses." },
        ]);
      } else {
        setIssues([
          { path: "/", message: "Something went wrong. Please try again." },
        ]);
      }
    }
  }

  // Above the early return, not below it: React counts hooks per render, and a
  // `useMemo` after `if (submitted)` is skipped on the very render where
  // submitting flips it -- which is the render that throws.
  const fieldIssues = useMemo(() => issuesByField(issues), [issues]);

  if (submitted) {
    return (
      <main className="mx-auto flex h-full max-w-2xl items-center p-6">
        <Card className="w-full">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <CheckCircle2 className="size-8 text-muted-foreground" />
            <p className="text-lg font-medium">
              Thank you — that is submitted.
            </p>
            <p className="text-sm text-muted-foreground">
              Your answers to {form_title} have been recorded.
            </p>
          </CardContent>
        </Card>
      </main>
    );
  }

  // One page and nothing to step through is a single page, whatever the
  // document says: a "Step 1 of 1" and a Back that cannot go back are noise.
  const stepping = paged && pager.total > 1;

  return (
    // The scroller is this element, not the page: the layout owns one viewport
    // so the assistant's composer stays on screen, and a long form has to scroll
    // inside what is left rather than growing past it.
    <main className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl p-6">
        {/* No title and no email: the header above carries both on every view.
            What is left is the pair of things that are only true here -- that
            typing is safe, and whether the last change reached the server. */}
        <header className="mb-6">
          <p className="text-sm text-muted-foreground">
            Your answers save as you go, so you can close this and come back.
            {closes_at
              ? ` Closes ${new Date(closes_at).toLocaleDateString()}.`
              : ""}
          </p>
          <p className="mt-1 h-5 text-sm text-muted-foreground">
            {save.status === "saving" ? "Saving…" : null}
            {save.status === "saved" ? "Saved" : null}
            {save.status === "error" ? (
              <span className="text-destructive">{save.message}</span>
            ) : null}
          </p>
        </header>

        {stepping ? (
          <PageProgress index={pager.index} total={pager.total} />
        ) : null}

        {/* The author's introduction, above the first section -- which on a
            paged form means the first page only, not a repeat on every page. */}
        {description && pager.isFirst ? (
          <Markdown className="mb-8 text-sm text-muted-foreground">
            {description}
          </Markdown>
        ) : null}

        {!editable ? (
          <p className="mb-6 rounded-md border border-destructive/50 bg-destructive/5 p-4 text-sm">
            This form is not accepting responses at the moment.
          </p>
        ) : null}

        <IssueSummary
          issues={issues}
          schema={schema}
          pages={pager.pages}
          answers={answers}
          onJump={stepping ? pager.goTo : undefined}
        />

        <div className="space-y-8">
          {(pager.current?.sections ?? []).map((section, i) => (
            <section key={section.id} className="space-y-5">
              <div>
                <h2
                  // Focus lands here on a page change, so a screen reader is not
                  // left at the bottom of a document that has been replaced.
                  ref={i === 0 ? headingRef : undefined}
                  tabIndex={i === 0 ? -1 : undefined}
                  className="text-lg font-medium outline-none"
                >
                  {section.title}
                </h2>
                {section.description ? (
                  <Markdown className="text-sm text-muted-foreground">
                    {section.description}
                  </Markdown>
                ) : null}
              </div>
              {section.fields
                .filter((field) => !hidden.has(field.id))
                .map((field) => (
                  <FieldInput
                    key={field.id}
                    field={
                      // A `required_if` that fired makes an otherwise-optional
                      // question mandatory; the marker has to follow.
                      alsoRequired.has(field.id)
                        ? { ...field, required: true }
                        : field
                    }
                    answer={answers[field.id]}
                    disabled={!editable}
                    issue={fieldIssues.get(field.id)}
                    attachments={attachments}
                    onChange={(next) => setAnswer(field.id, next)}
                    onAttachmentsChange={changeAttachments}
                  />
                ))}
            </section>
          ))}
        </div>

        {stepping ? (
          <PageNav
            isFirst={pager.isFirst}
            isLast={pager.isLast}
            busy={pendingMove !== null}
            onBack={() => move(-1)}
            onNext={() => move(1)}
          >
            <Button onClick={submit} disabled={!editable}>
              Submit
            </Button>
          </PageNav>
        ) : (
          <Button className="mt-10" onClick={submit} disabled={!editable}>
            Submit
          </Button>
        )}
      </div>
    </main>
  );
}

/** Does anything on this page control what comes after it? */
function pageIsWatched(page: Page | undefined, watched: Set<string>): boolean {
  return (
    page?.sections.some((section) =>
      section.fields.some((f) => watched.has(f.id)),
    ) ?? false
  );
}
