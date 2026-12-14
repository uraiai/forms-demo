// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

export type {
  Answer,
  Choice,
  Field,
  FieldKind,
  FormSchema,
  SchemaIssue,
  Section,
} from "./generated/schema";

/** Mirrors `MeResponse` in ob-service (`src/routes/me.rs`). */
export interface Me {
  clerk_user_id: string;
  clerk_org_id: string;
  role: "admin" | "member";
  active_form_count: number;
}

/**
 * Mirrors `repo::forms::ParticipantTheme`. Each one is a
 * `[data-participant-theme]` block in app.css and a favicon in public/.
 */
export const PARTICIPANT_THEMES = ["rose", "emerald", "sky", "amber", "slate", "indigo"] as const;
export type ParticipantTheme = (typeof PARTICIPANT_THEMES)[number];

/** Mirrors `repo::forms::Form`. */
export interface Form {
  id: string;
  title: string;
  description: string | null;
  status: "draft" | "published" | "closed";
  opens_at: string | null;
  closes_at: string | null;
  published_version_id: string | null;
  archived_at: string | null;
  created_by_clerk_user_id: string;
  /** Anyone with the join link may ask for an invitation to their own address. */
  is_public: boolean;
  /** Whether participants get the assistant beside the form. */
  participant_assistant: boolean;
  /** The palette the participant pages are drawn in. */
  participant_theme: ParticipantTheme;
  created_at: string;
  updated_at: string;
}

export interface FormSummary extends Form {
  draft_version: number | null;
}

export interface FormVersion {
  id: string;
  version: number;
  revision: number;
  schema: import("./generated/schema").FormSchema;
  published_at: string | null;
}

/** Response of GET/POST /api/forms/:id and the publish endpoint. */
export interface FormDetail {
  form: Form;
  published_version: FormVersion | null;
  draft: FormVersion | null;
}

export interface FormList {
  forms: FormSummary[];
}

/** Mirrors the payload of `GET /api/dashboard`. */
export interface Dashboard {
  counts: {
    total: number;
    published: number;
    drafts: number;
    closing_soon: number;
  };
  upcoming_deadlines: { id: string; title: string; closes_at: string }[];
  recent_submissions: RecentSubmission[];
  submissions_enabled: boolean;
}

export interface RecentSubmission {
  id: string;
  form_id: string;
  form_title: string;
  email: string;
  submitted_at: string;
}

/** Mirrors `repo::invitations::Invitation`. */
export interface Invitation {
  id: string;
  form_id: string;
  email: string;
  status: "pending" | "opened" | "submitted" | "revoked";
  /** `self` when the participant asked for it through a public form's join link. */
  source: "team" | "self";
  opened_at: string | null;
  send_count: number;
  last_sent_at: string | null;
  created_at: string;
}

export interface InvitationList {
  invitations: Invitation[];
}

export interface InviteResult {
  sent: Invitation[];
  skipped: { email: string; reason: string }[];
}

/** `POST /api/p/landing` -- what the magic-link page shows before exchange. */
export interface ParticipantLanding {
  email: string;
  form_title: string;
  already_submitted: boolean;
  accepting: boolean;
  participant_theme: ParticipantTheme;
}

/** `GET /api/p/join/:formId` -- what a public form's join page shows. */
export interface PublicJoin {
  form_title: string;
  description: string | null;
  closes_at: string | null;
  accepting: boolean;
  participant_theme: ParticipantTheme;
}

/** `GET /api/p/form`. */
export interface ParticipantForm {
  email: string;
  form_title: string;
  /** Markdown, rendered by `Markdown`. The builder's "form description". */
  description: string | null;
  schema: import("./generated/schema").FormSchema;
  answers: Record<string, import("./generated/schema").Answer>;
  status: "in_progress" | "submitted";
  accepting: boolean;
  editable: boolean;
  closes_at: string | null;
  /** A file answer stores attachment ids; these give them names. */
  attachments: Attachment[];
  /** What conditional logic decided, computed server-side. */
  logic: FormLogic;
  /**
   * Field ids some condition reads. The page flushes its autosave immediately
   * when one of these changes rather than waiting out the debounce, so a radio
   * that reveals questions feels instant.
   */
  watched: string[];
  /**
   * The page this participant was last on, named by the section that opens it.
   * A hint: one that no longer names a page in their version is ignored.
   */
  resume_page: string | null;
  /** Whether this form offers the assistant. The deployment must also have one. */
  assistant_enabled: boolean;
  participant_theme: ParticipantTheme;
}

/** Mirrors `repo::attachments::Attachment`. */
export interface Attachment {
  id: string;
  field_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  uploaded_at: string;
}

/** `POST /api/p/attachments?field_id=...` — the stored file, and the question's
 *  new answer, which the service updates itself so an uploaded file is never
 *  left unreferenced. */
export interface UploadResult {
  attachment: Attachment;
  answer: import("./generated/schema").Answer | null;
}

/** `DELETE /api/p/attachments/:id`. */
export interface DetachResult {
  field_id: string;
  answer: import("./generated/schema").Answer | null;
}

// ---------------------------------------------------------------------------
// Responses. Mirrors `routes::submissions` in ob-service.
//
// Answers arrive in the same `Answer` shape the participant side writes, so a
// stored answer renders through the same types as a live one. Select answers
// carry the option *id*; the label comes from the column's `options`, which is
// every id ever offered for that question.
// ---------------------------------------------------------------------------

/** A question, reconciled across every version of the form that had it. */
export interface ResponseColumn {
  field_id: string;
  /** The newest version's wording — renaming a question does not split it. */
  label: string;
  field_type: string;
  required: boolean;
  options: import("./generated/schema").Choice[];
  /** False for a question the newest version dropped; its answers remain. */
  in_current_version: boolean;
  /** The type or option set changed between versions, so aggregates hide a
   *  shifted question and the view says so. */
  diverged: boolean;
}

export interface SubmissionCounts {
  total: number;
  submitted: number;
  in_progress: number;
}

export interface SubmissionSummary {
  id: string;
  email: string;
  status: "in_progress" | "submitted";
  invitation_status: Invitation["status"];
  form_version_id: string;
  version: number;
  first_opened_at: string | null;
  last_saved_at: string | null;
  submitted_at: string | null;
  /** Questions answered, of the number their version asked. A skip is an
   *  absence, so neither can be counted from `answers` alone. */
  answered: number;
  questions: number;
  answers: Record<string, import("./generated/schema").Answer>;
}

/** `GET /api/forms/:id/submissions`. */
export interface SubmissionList {
  form: Form;
  columns: ResponseColumn[];
  counts: SubmissionCounts;
  /** Every attachment referenced by the submissions on this page. */
  attachments: Attachment[];
  /** The window the service actually applied, echoed so the pager cannot
   *  disagree with it. */
  page: { limit: number; offset: number };
  submissions: SubmissionSummary[];
}

/** A field as one version asked it, for the single-submission view. */
export interface AskedField {
  field_id: string;
  label: string;
  field_type: string;
  required: boolean;
  options: import("./generated/schema").Choice[];
  section_position: number;
  field_position: number;
}

/** `GET /api/forms/:id/submissions/:sid`. */
export interface SubmissionDetail {
  form: Form;
  submission: SubmissionSummary;
  attachments: Attachment[];
  fields: AskedField[];
  /**
   * The Urai knowledge collection holding this response's documents, or `null`
   * when the deployment has no Urai key at all.
   */
  knowledge: ResponseKnowledge | null;
  /**
   * The participant's conversations with their assistant, or `null` when they
   * never had one. See `SubmissionAssistant`.
   */
  assistant: SubmissionAssistant | null;
}

/**
 * What the response page needs to show the participant's assistant
 * conversations read-only.
 *
 * `chat_user_id` is the id the participant's chat is filed under, and the
 * viewer can only open a thread as its owner. Treat it as sensitive: it is
 * never logged, stored or put in a URL.
 */
export interface SubmissionAssistant {
  chat_user_id: string;
  /** Oldest first: the order they were started in. */
  threads: { thread_id: string; created_at: string }[];
}

/** One attachment's standing in the knowledge collection. */
export interface DocumentStatus {
  attachment_id: string;
  filename: string;
  /**
   * `pending` — pushed, still being indexed. `ready` — searchable.
   * `skipped` — a type Urai has no reader for, so it was never sent.
   * `failed` — Urai took it and could not read it.
   */
  status: "pending" | "ready" | "skipped" | "failed";
  error: string | null;
}

export interface ResponseKnowledge {
  /**
   * The **form's** collection. `null` until the first document of any response
   * to this form is pushed, which is also the signal that there is nothing for
   * the chat to read yet.
   *
   * Mounted on the widget as its knowledge scope. Note what that now means: the
   * thread's hard limit is the whole form, because a collection holds a whole
   * form. Narrowing to one response is `path`, below.
   */
  collection_id: string | null;
  answers_indexed: boolean;
  /**
   * Every file somebody decided about, `skipped` ones included — a reviewer who
   * assumes the chat has read every attachment is worse off than one who can
   * see which were never sent.
   */
  documents: DocumentStatus[];
}

export interface DistributionBar {
  /** Option id, or "true"/"false" for a checkbox. Grouped by id, never label. */
  key: string;
  label: string;
  n: number;
}

export interface FieldStats extends ResponseColumn {
  /** Submitted responses that answered this question. */
  answered: number;
  /** Reads drafts as well: the measure about people who did not finish. */
  drop_off: { answered: number; reached: number };
  distribution: DistributionBar[] | null;
  numeric: { n: number; min: number; max: number; avg: number; median: number } | null;
  date_range: { n: number; min: string; max: string } | null;
}

export interface Funnel {
  invited: number;
  opened: number;
  started: number;
  submitted: number;
}

/** `GET /api/forms/:id/analytics`. */
export interface Analytics {
  form: Form;
  counts: SubmissionCounts;
  funnel: Funnel;
  fields: FieldStats[];
}

/** `GET /api/submissions` — the Submissions index. */
export interface SubmissionsOverview {
  forms: { form: Form; submitted: number; in_progress: number }[];
}

// --- Projects ---------------------------------------------------------------
//
// A board: an ordered set of columns that submissions are walked through. The
// three "system" statuses move cards by themselves; everything past that is a
// human drag. See ob-service/src/domain/pipeline.rs for the rules.

/** Where a participant is in the response lifecycle. Mirrors `LifecycleStatus`. */
export type LifecycleStatus = "invited" | "in_progress" | "submitted" | "revoked";

export type Priority = "none" | "low" | "medium" | "high" | "urgent";

export type LabelColor =
  | "gray" | "red" | "orange" | "amber" | "green"
  | "teal" | "blue" | "indigo" | "purple" | "pink";

/** Mirrors `repo::projects::Template`. */
export interface ProjectTemplate {
  id: string;
  slug: string | null;
  name: string;
  description: string | null;
  definition: TemplateDefinition;
  /** Shipped with the product rather than authored by this org. */
  built_in: boolean;
}

/** Mirrors `domain::pipeline::TemplateDefinition`. */
export interface TemplateDefinition {
  template_version: number;
  stages: {
    key: string;
    name: string;
    description?: string | null;
    kind: StageKind;
    statuses: LifecycleStatus[];
  }[];
  labels: { name: string; color: LabelColor }[];
}

export type StageKind = "system" | "manual";

/** Mirrors `repo::projects::Project`. */
export interface Project {
  id: string;
  name: string;
  description: string | null;
  created_from_template_id: string | null;
  archived_at: string | null;
  created_by_clerk_user_id: string;
  created_at: string;
  updated_at: string;
}

/** `GET /api/projects`. */
export interface ProjectSummary extends Project {
  forms: number;
  cards: number;
}

/** Mirrors `repo::projects::Stage`. A column of the board. */
export interface Stage {
  id: string;
  name: string;
  description: string | null;
  position: number;
  kind: StageKind;
  archived_at: string | null;
}

/**
 * Which column absorbs a lifecycle status. A status missing from the list is
 * hidden; two entries sharing a `stage_id` are combined into one column.
 */
export interface StageStatus {
  status: LifecycleStatus;
  stage_id: string;
}

/** Mirrors `repo::projects::Label`. */
export interface ProjectLabel {
  id: string;
  name: string;
  color: LabelColor;
  position: number;
}

/** Mirrors `repo::projects::AttachedForm`. */
export interface AttachedForm {
  id: string;
  title: string;
  /** The same union as `Form["status"]`, so a status→label lookup stays exhaustive. */
  status: Form["status"];
  cards: number;
}

/** Mirrors `repo::cards::Card`. One invitation's place on the board. */
export interface BoardCard {
  id: string;
  form_id: string;
  form_title: string;
  invitation_id: string;
  email: string;
  lifecycle_status: LifecycleStatus;
  /** `null` when this card's status maps to no column — it sits in the tray. */
  stage_id: string | null;
  /** While true the service owns `stage_id`; a cross-column drag pins it. */
  auto_tracked: boolean;
  position: number;
  priority: Priority;
  entered_stage_at: string;
  invitation_status: Invitation["status"];
  submission_id: string | null;
  submitted_at: string | null;
  notes: number;
  label_ids: string[];
  created_at: string;
}

/** `GET /api/projects/:id`. The whole board in one payload. */
export interface Board {
  project: Project;
  stages: Stage[];
  stage_statuses: StageStatus[];
  labels: ProjectLabel[];
  forms: AttachedForm[];
  cards: BoardCard[];
  lifecycle_statuses: LifecycleStatus[];
}

/** Mirrors `repo::cards::Note`. */
export interface CardNote {
  id: string;
  /** Opaque — resolved to a name in the browser against Clerk's memberships. */
  author_clerk_user_id: string;
  body: string;
  created_at: string;
  updated_at: string;
}

/** Mirrors `repo::cards::Transition`. */
export interface CardTransition {
  id: string;
  from_stage_id: string | null;
  to_stage_id: string | null;
  /** `null` means the service moved it rather than a person. */
  moved_by_clerk_user_id: string | null;
  occurred_at: string;
}

/** `GET /api/projects/:id/cards/:cardId`. */
export interface CardDetail {
  card: BoardCard;
  notes: CardNote[];
  history: CardTransition[];
}

/** Mirrors `repo::projects::StageMetric`. */
export interface StageMetric {
  stage_id: string;
  name: string;
  position: number;
  current: number;
  ever_entered: number;
  closed_visits: number;
  median_dwell_seconds: number | null;
}

/**
 * `GET /api/projects/:id/funnel`. Two independent blocks: `board` is how the
 * team moves work, `lifecycle` is how participants move through each form.
 * Neither is derived from the other — see the handler for why.
 */
export interface ProjectFunnel {
  board: StageMetric[];
  lifecycle: { form_id: string; title: string; funnel: Funnel }[];
}

/**
 * Mirrors `domain::logic::Evaluation`. Computed on the server and never in the
 * browser: two evaluators would disagree on numeric equality.
 */
export interface FormLogic {
  /** Questions this respondent is not being asked. */
  hidden: string[];
  /**
   * Sections this respondent is not being shown. Not derivable from `hidden`
   * for a section that has no questions -- a disclaimer, an interstitial --
   * which is exactly what an author puts on a page of its own.
   */
  hidden_sections: string[];
  /** Questions a `required_if` has made mandatory. */
  required: string[];
  /** Failed cross-field rules, addressed like answer issues. */
  issues: import("./generated/schema").SchemaIssue[];
}

// --- Sidebar nav ------------------------------------------------------------
//
// What `GET /api/nav` returns: the two lists the sidebar stacks under each of
// its section labels. Mirrors `routes::nav`.

/** A form as the sidebar draws it. `status` is the dot beside the row. */
export interface NavForm {
  id: string;
  title: string;
  status: Form["status"];
  updated_at: string;
}

export interface NavProject {
  id: string;
  name: string;
  updated_at: string;
}

/**
 * One section: what this member pinned, in their order, and then the rest of
 * the org's most recently touched, with the pinned ones removed.
 */
export interface NavSection<T> {
  pinned: T[];
  recent: T[];
}

export interface NavData {
  forms: NavSection<NavForm>;
  projects: NavSection<NavProject>;
}

// --- Search -----------------------------------------------------------------
//
// The envelope of `POST /api/search`, mirroring `routes::search`. This is the
// third copy of it -- the Rust handler writes it, `ob-urai-lib/types.ts`
// describes it for the agents, and this describes it for the browser. A
// field added to one is added to all three or to none.
//
// Two indexes with nothing in common but the word typed into them. The forms
// half is Postgres: exact, current, and about what a form *asks*. The responses
// half is Urai: ranked, seconds behind an upload, and about what people
// *wrote*. They are never merged into one list, because a ranking cannot honour
// both contracts at once.

/** The request body. Snake_case, because it is sent to the service verbatim. */
export interface SearchRequest {
  query: string;
  /** `all` (the default), `forms`, or `responses`. */
  scope?: "all" | "forms" | "responses";
  /** Narrows the *response* half to one form. The forms half is never scoped. */
  form_id?: string;
  /** Narrows the response half to the forms feeding one board. */
  project_id?: string;
  /** Narrows the response half to one response, and outranks `form_id`. */
  submission_id?: string;
  /** Passages, not documents. Default 8, ceiling 100. */
  limit?: number;
  offset?: number;
  include_archived?: boolean;
}

/** One form whose title, description, question or option matched. */
export interface FormMatch {
  id: string;
  title: string;
  description: string | null;
  status: Form["status"];
  archived: boolean;
  updated_at: string;
  matched: {
    /** The term is in the title or the description. */
    title: boolean;
    /** Labels of the published questions that matched, in document order. */
    fields: string[];
  };
}

/** One passage of one document, with the citation already rendered. */
export interface SearchPassage {
  seq: number;
  /** PDF and PowerPoint only. Never invented for a format without pages. */
  page: number | null;
  /** Present when the document has headings. */
  section: string | null;
  /** The whole citation as one printable string: `p. 4`, `excerpt 13`. */
  reference: string | null;
  score: number;
  /** Returned whole and unmarked -- there is no highlighting. */
  content: string;
}

/**
 * One document that matched, and the response it belongs to.
 *
 * Every hit has been resolved back to a submission this organization owns --
 * the service drops any it cannot -- so `email` and `submission_id` are facts
 * about our own rows rather than anything Urai reported.
 */
export interface ResponseMatch {
  submission_id: string;
  form_id: string;
  form_title: string;
  email: string;
  status: "in_progress" | "submitted";
  submitted_at: string | null;
  document: { id: string; name: string };
  score: number;
  passages: SearchPassage[];
}

export interface SearchResult {
  query: string;
  /** Which halves actually ran. A half the caller cannot search is absent. */
  searched: ("forms" | "responses")[];
  form_id: string | null;
  project_id: string | null;
  submission_id: string | null;
  forms: FormMatch[];
  responses: {
    results: ResponseMatch[];
    /**
     * There is no total -- the index cannot report a match count honestly.
     * Page until this is false. Counted in passages, not documents, so a page
     * can hold fewer documents than the limit asked for.
     */
    has_more: boolean;
    /**
     * Whether this deployment has a response index at all. It describes the
     * deployment, not this call.
     *
     * `false` with an empty `results` means nothing was ever indexed. `true`
     * with an empty `results` means the search ran and matched nothing. Telling
     * somebody their documents do not mention a thing their documents mention
     * is why these are two fields and not one.
     */
    available: boolean;
  };
}
