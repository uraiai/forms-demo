// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * The English catalogue, and the source of truth for what a message id is.
 *
 * Messages are ICU MessageFormat. Two rules keep translation honest:
 *
 *   * **A message is a whole sentence.** Never assemble prose from fragments in
 *     JSX — French moves words that English keeps in place, and a fragment
 *     cannot be reordered by a translator. Sentences that wrap a link use
 *     rich-text tags (`<a>…</a>`) rather than being split in two.
 *   * **Counts go through `plural`, never `n === 1`.** French treats 0 as
 *     singular, so `{n, plural, one {…} other {…}}` and CLDR get it right where
 *     a hand-rolled ternary does not.
 */
export const en = {
  // --- shared ---------------------------------------------------------------
  "common.cancel": "Cancel",
  "common.delete": "Delete",
  "common.add": "Add",
  "common.reload": "Reload",
  "common.loading": "Loading…",
  "common.saving": "Saving…",
  "common.saved": "Saved",
  "common.notSaved": "Not saved",
  "common.none": "None yet.",
  "common.nothingYet": "Nothing yet.",
  "common.previous": "Previous",
  "time.justNow": "just now",
  "common.next": "Next",

  // --- enums the API returns raw -------------------------------------------
  // These had no English string at all before: the API value was printed
  // directly, so `published` and `in_progress` reached the screen as-is.
  "enum.formStatus.draft": "Draft",
  "enum.formStatus.published": "Published",
  "enum.formStatus.closed": "Closed",
  "enum.invitationStatus.pending": "Pending",
  "enum.invitationStatus.opened": "Opened",
  "enum.invitationStatus.submitted": "Submitted",
  "enum.invitationStatus.revoked": "Revoked",
  "enum.submissionStatus.in_progress": "In progress",
  "enum.submissionStatus.submitted": "Submitted",
  // One set of words for the participant lifecycle, used by the board, the
  // board settings and the responses table alike. Previously these three
  // disagreed with each other in English.
  "enum.lifecycle.invited": "Invited",
  "enum.lifecycle.in_progress": "In progress",
  "enum.lifecycle.submitted": "Submitted",
  "enum.lifecycle.revoked": "Withdrawn",
  "enum.lifecycleHelp.invited": "Sent the form, not opened it yet.",
  "enum.lifecycleHelp.in_progress": "Opened their link and has a draft.",
  "enum.lifecycleHelp.submitted": "Sent their answers back.",
  "enum.lifecycleHelp.revoked": "Their invitation was withdrawn.",
  "enum.priority.none": "None",
  "enum.priority.low": "Low",
  "enum.priority.medium": "Medium",
  "enum.priority.high": "High",
  "enum.priority.urgent": "Urgent",
  "enum.role.admin": "Admin",
  "enum.role.member": "Member",
  "enum.stageKind.system": "Automatic",
  "enum.stageKind.manual": "Manual",

  // --- question types -------------------------------------------------------
  "fieldKind.short_text": "Short text",
  "fieldKind.long_text": "Long text",
  "fieldKind.email": "Email",
  "fieldKind.number": "Number",
  "fieldKind.date": "Date",
  "fieldKind.single_select": "Single select",
  "fieldKind.multi_select": "Multi select",
  "fieldKind.checkbox": "Checkbox",
  "fieldKind.file": "File upload",
  "fieldKind.text_block": "Text",

  // --- navigation and shell -------------------------------------------------
  "nav.brand": "Forms",
  "nav.dashboard": "Dashboard",
  "nav.forms": "Forms",
  "nav.ask": "Ask Forms",
  "nav.submissions": "Submissions",
  "nav.projects": "Projects",
  "nav.team": "Team",
  "nav.settings": "Settings",
  // The sidebar's Forms and Projects sections. A row is a form or a project;
  // the pin is what keeps one there once the org has moved on to something
  // else.
  "nav.forms.empty": "No forms yet.",
  "nav.projects.empty": "No projects yet.",
  "nav.pin": "Pin {title} to the sidebar",
  "nav.unpin": "Unpin {title}",
  "nav.reorder": "Reorder {title}",
  "nav.pinFailed": "Could not save your pinned items.",
  "layout.createOrg.title": "Create an organization",
  "layout.createOrg.body":
    "Forms belong to an organization, so you need one before you can start.",

  // --- dashboard ------------------------------------------------------------
  "dashboard.meta": "Dashboard",
  "dashboard.title": "Dashboard",
  "dashboard.stat.forms": "Forms",
  "dashboard.stat.published": "Published",
  "dashboard.stat.drafts": "Drafts",
  "dashboard.stat.closingThisWeek": "Closing this week",
  "dashboard.deadlines.title": "Upcoming deadlines",
  "dashboard.deadlines.empty":
    "No published form has a closing date. Set one on a form to see it here.",
  "dashboard.latest.title": "Latest submissions",
  "dashboard.latest.notCollecting":
    "Not collecting responses yet — this fills in once people can reply.",
  "dashboard.latest.empty":
    "No responses yet. Invite someone from a published form and their answers land here.",
  "dashboard.empty": "Nothing here yet. <a>Create your first form</a>.",
  "dashboard.deadline.today": "{date} · today",
  "dashboard.deadline.inDays": "{date} · {days, plural, one {# day} other {# days}}",

  // --- forms list -----------------------------------------------------------
  "forms.meta": "Forms",
  "forms.title": "Forms",
  "forms.newPlaceholder": "New form title",
  "forms.newLabel": "New form title",
  "forms.create": "Create form",
  "forms.creating": "Creating…",
  "forms.needTitle": "Give the form a title.",
  "forms.empty.title": "No forms yet",
  "forms.empty.body": "Name one above and start adding questions.",
  "forms.empty.archivedTitle": "Nothing archived",
  "forms.empty.archivedBody":
    "Archiving a form takes it out of the way without touching the responses it already has.",
  "forms.noDescription": "No description",
  "forms.actions": "Actions for {title}",
  "forms.archive": "Archive",
  "forms.restore": "Restore",
  "forms.archived": "Archived",
  "forms.filter.active": "Active",
  "forms.filter.archived": "Archived",
  "forms.archiveFailed": "Could not archive that form.",
  "forms.restoreFailed": "Could not restore that form.",
  "forms.delete": "Delete form",
  "forms.deleteConfirm":
    "Delete \u201c{title}\u201d? The form, its version history and every invitation go with it, and this cannot be undone.\n\nAnyone already invited loses their link.",
  "forms.deleteHasSubmissions":
    "{count, plural, one {# person has} other {# people have}} already started this form, so it cannot be deleted \u2014 that would take their answers with it.",
  "forms.deleteHasCards":
    "\u201c{title}\u201d also feeds a board. Deleting it removes {cards, plural, one {# card} other {# cards}}{notes, plural, =0 {} one { and # note} other { and # notes}} from it.\n\nContinue?",
  "forms.deleteFailed": "Could not delete that form.",
  "forms.unpublishedEdits": "unpublished edits",
  "forms.closes": "Closes {date}",
  "forms.updated": "Updated {date}",

  // --- builder --------------------------------------------------------------
  "builder.meta": "{title} — builder",
  "builder.metaFallback": "Builder",
  "builder.allForms": "All forms",
  "builder.untitledForm": "Untitled form",
  "builder.untitledSection": "Untitled section",
  "builder.untitledQuestion": "Untitled question",
  "builder.emptyTextBlock": "Write something for participants to read",
  "builder.page": "Page {n}",
  "builder.section": "Section",
  "builder.live": "live: v{version}",
  "builder.invitations": "Invitations",
  "builder.preview": "Preview",
  "builder.ask": "Help create this form",
  "builder.responses": "Responses",
  "builder.publish": "Publish",
  "builder.closes": "Closes {date}",
  "builder.addSection": "Add section",
  "builder.addQuestion": "Add question",
  "builder.reorderSection": "Reorder section {title}",
  "builder.reorderQuestion": "Reorder question {label}",
  "builder.collapseSection": "Collapse section {title}",
  "builder.expandSection": "Expand section {title}",
  "builder.collapseAll": "Collapse all",
  "builder.expandAll": "Expand all",
  "builder.sectionSummary": "{n, plural, =0 {No questions} one {# question} other {# questions}}",
  "builder.conflict.title": "Someone else edited this form",
  "builder.conflict.body":
    "Your changes were not saved, so theirs are not lost. Reload to pick up their version — you will lose what you typed since.",
  "builder.fixBeforePublishing": "Fix these before publishing",
  "builder.toast.needTitle": "A form needs a title",
  "builder.toast.detailsFailed": "Could not save the form details",
  "builder.toast.saveFailed": "Could not save",
  "builder.toast.published": "Published",
  "builder.toast.notReady": "This form is not ready to publish yet",
  "builder.toast.publishFailed": "Could not publish",

  // --- preview ---------------------------------------------------------------
  // Beside a checkbox question, on the participant's form and in the builder.
  "field.checkboxYes": "Yes",
  "preview.meta": "{title} — preview",
  "preview.metaFallback": "Preview",
  "preview.banner":
    "Preview of the current draft. Nothing here is saved, and no one is notified.",
  "preview.nothingYet": "Add a question, and it will show up here.",
  "preview.issues": "A participant would see these",
  "preview.reset": "Start again",
  "preview.answeredCount":
    "{count, plural, =0 {Nothing answered yet} one {# question answered} other {# questions answered}}",

  // --- Ask Forms --------------------------------------------------------
  // The chat with the agent.
  "ask.meta": "Ask Forms",
  "ask.title": "Ask Forms",
  "ask.subtitle":
    "Ask about any form, the responses to it, or a board \u2014 or describe a change and it will make it.",
  "ask.context.label": "About",
  "ask.context.all": "Everything",
  "ask.connecting": "Connecting\u2026",
  "ask.tokenFailed":
    "Could not start an AI session. Reload the page, and if it keeps happening the agent credentials need looking at.",
  "ask.notConfigured":
    "Ask Forms is not configured for this deployment. Set URAI_WIDGET_TOKEN and restart the app.",
  "ask.placeholder": "Ask about your forms, or describe a change\u2026",
  "ask.placeholderForm": "Ask about \u201c{title}\u201d, or describe a change\u2026",
  "ask.welcome":
    "Ask me anything about your forms and the people filling them in \u2014 who has replied, where they drop off, what a board looks like. Tell me to build or change a form and I will do that too.",
  "ask.welcomeForm":
    "We are looking at \u201c{title}\u201d. Tell me what to create or change and I will build it.",

  // --- cards in the chat ------------------------------------------------------
  // What an agent can show under a reply.
  "chatCards.missing": "This is no longer available.",
  "chatCards.failed": "This could not be loaded.",
  "chatCards.invalid": "This card could not be shown.",
  "chatCards.link.builder": "Edit",
  "chatCards.link.responses": "Responses",
  "chatCards.link.analytics": "Analytics",
  "chatCards.link.invites": "Invitations",
  "chatCards.link.preview": "Preview",
  "chatCards.link.focus": "Ask about this form",
  "chatCards.form.unpublished": "Unpublished changes",
  "chatCards.form.unfinished": "Who hasn’t finished?",
  "chatCards.form.askUnfinished": "Who hasn’t finished “{title}” yet?",
  "chatCards.funnel.invited": "Invited",
  "chatCards.funnel.opened": "Opened",
  "chatCards.funnel.started": "Started",
  "chatCards.funnel.submitted": "Submitted",
  "chatCards.formList.title": "{count, plural, one {# form} other {# forms}}",
  "chatCards.formList.counts": "{submitted} submitted · {inProgress} in progress",
  "chatCards.outline.draft": "Draft",
  "chatCards.outline.published": "Published v{version}",
  "chatCards.outline.changed": "{count, plural, one {# question added or changed} other {# questions added or changed}}",
  "chatCards.outline.removed": "{count, plural, one {# question removed} other {# questions removed}}",
  "chatCards.responses.count": "{count, plural, one {# person} other {# people}}",
  "chatCards.responses.more": "And {count} more in Responses",
  "chatCards.responses.progress": "{answered} of {questions}",
  "chatCards.question.answered": "{answered} of {submitted} answered",
  "chatCards.question.numeric": "Median {median}, from {min} to {max}",
  "chatCards.question.freeText": "Written answers have no chart. Open Responses to read them.",
  "chatCards.board.open": "Open in {project}",
  "chatCards.board.where": "{form}{hasStage, select, yes { · {stage}} other { · not on the board}}",

  // --- the chat beside one response -----------------------------------------
  // Same agent as Ask Forms, scoped to that response's documents.
  "ask.placeholderResponse": "Ask about {email}\u2019s response\u2026",
  "ask.welcomeResponse":
    "This is {email}\u2019s response. Ask me what they answered, what is in the files they uploaded, or how it compares with everyone else\u2019s.",
  "responseChat.title": "Ask about this response",
  "responseChat.hint": "What they answered, and what is in the files they uploaded.",
  "responseChat.unconfigured": "The response analyst is not configured for this deployment.",
  "responseChat.docs.heading": "Documents",
  "responseChat.docs.pending": "{filename} \u2014 still being indexed",
  "responseChat.docs.skipped":
    "{filename} \u2014 not searchable. Only PDF, Word, PowerPoint, Markdown and text can be read.",
  "responseChat.docs.failed": "{filename} \u2014 could not be read",

  // --- properties panel -----------------------------------------------------
  "props.empty":
    "Select the form title, a section, or a question in the form to edit its settings.",
  "props.sectionGone": "That section no longer exists.",
  "props.questionGone": "That question no longer exists.",
  "props.noExtraSettings": "No extra settings.",
  "props.heading.form": "Form",
  "props.heading.section": "Section",
  "props.heading.question": "Question",
  "props.heading.textBlock": "Text",
  "props.textBlock.body": "Text",
  "props.textBlock.bodyHint": "Shown to participants between the questions. Markdown works: **bold**, lists and links.",
  "props.textBlock.delete": "Delete text",
  "props.form.title": "Title",
  "props.form.titlePlaceholder": "Untitled form",
  "props.form.description": "Description",
  "props.form.descriptionHint":
    "Shown to participants above the first section. Saved as markdown, so the source view (and the assistant) can edit it directly.",
  "props.form.opens": "Opens",
  "props.form.opensHint": "Leave empty to open as soon as it is published.",
  "props.form.closes": "Closes",
  "props.form.closesHint": "Leave empty and it never closes on its own.",
  "props.form.pages": "Pages",
  "props.form.pagesHint":
    "A long form is easier to finish a page at a time. Every section starts its own page unless you say it continues the one before.",
  "props.form.pagesSingle": "One long page",
  "props.form.pagesPaged": "Multiple pages",
  "props.section.continues": "Continue on the previous page",
  "props.section.continuesHint":
    "Keeps this section on the same page as the one above rather than starting a new one.",
  "props.section.title": "Title",
  "props.section.description": "Description",
  "props.section.descriptionHint":
    "Shown under the section heading. Saved as markdown, so the source view (and the assistant) can edit it directly.",
  "props.section.visibleIf": "Show this section when",
  "props.section.visibleIfHint":
    "Leave empty to always show it. A hidden section takes every question inside it, whatever their own conditions say. Guard each side of an || with has(), e.g. has(answers.x) && answers.x == \"yes\" — an unanswered question is an error, not a false.",
  "props.section.delete": "Delete section",
  "props.question.type": "Type",
  "props.question.typeHint": "Changing this clears the settings below.",
  "props.question.label": "Label",
  "props.question.labelPlaceholder": "What are you asking?",
  "props.question.help": "Help text",
  "props.question.helpHint": "Optional guidance shown under the label.",
  "props.question.required": "Required",
  "props.question.advanced": "Advanced",
  "props.question.key": "Name",
  "props.question.keyHint":
    "Optional. Used in conditions and as the CSV column heading. Letters, numbers and _ only.",
  "props.question.keyPlaceholder": "target_canada",
  "props.question.visibleIf": "Show this question when",
  "props.question.visibleIfHint":
    "Leave empty to always show it. A yes/no condition, e.g. answers.target_canada == \"yes\". Guard each side of an || with has(), e.g. has(answers.x) && answers.x == \"yes\" — an unanswered question is an error, not a false.",
  "props.question.visibleIfPlaceholder": 'answers.target_canada == "yes"',
  "props.question.requiredIf": "Require an answer when",
  "props.question.requiredIfHint":
    "Leave empty to use the Required tick above. Only applies while the question is shown.",
  "props.question.requiredIfPlaceholder": "answers.headcount > 50",
  "props.question.delete": "Delete question",
  "props.maxLength": "Maximum length",
  "props.maxLengthHint": "Leave empty for no limit.",
  "props.minimum": "Minimum",
  "props.maximum": "Maximum",
  "props.wholeNumbers": "Whole numbers only",
  "props.earliest": "Earliest",
  "props.latest": "Latest",
  "props.minChoices": "Min choices",
  "props.maxChoices": "Max choices",
  "props.maxFiles": "Maximum files",
  "props.acceptedTypes": "Accepted types",
  "props.acceptedTypesHint": "Comma separated, e.g. .pdf, image/*",
  "props.options": "Options",
  "props.optionPlaceholder": "Option",
  "props.removeOption": "Remove option",
  "props.addOption": "Add option",

  // --- field preview --------------------------------------------------------
  "preview.shortAnswer": "Short answer",
  "preview.longAnswer": "Long answer",
  "preview.emailPlaceholder": "name@example.com",
  "preview.wholeNumber": "Whole number",
  "preview.number": "Number",
  "preview.numberRange": "{min} to {max}",
  "preview.yes": "Yes",
  "preview.chooseExactly": "Choose {min}",
  "preview.chooseRange": "Choose {min}–{max}",
  "preview.chooseAtLeast": "Choose {min} or more",
  "preview.noOptions": "No options yet — add some in the panel on the right.",
  "preview.unlabelledOption": "Unlabelled option",
  "preview.upload": "{max, plural, one {Upload a file} other {Upload up to # files}}",
  "preview.acceptList": "({types})",

  // --- invitations ----------------------------------------------------------
  "invites.meta": "Invitations",
  "invites.title": "Invitations",
  "invites.backToBuilder": "Back to the builder",
  "invites.publishFirst":
    "Publish this form before inviting anyone — a participant needs a published version to fill in.",
  "invites.emailsPlaceholder": "ada@example.com, grace@example.com",
  "invites.emailsLabel": "Email addresses to invite",
  "invites.send": "Send invitations",
  "invites.sending": "Sending…",
  "invites.needAnEmail": "Enter at least one email address.",
  "invites.sentCount": "{count, plural, one {Sent # invitation.} other {Sent # invitations.}}",
  "invites.skipped": "Skipped {email} — {reason}",
  "invites.reason.already_invited": "already has a live invitation.",
  "invites.reason.not_an_email": "that is not an email address.",
  "invites.reason.suppressed": "this address previously bounced.",
  "invites.resent": "Invitation re-sent.",
  "invites.revoked": "Invitation revoked.",
  "invites.resendFailed":
    "Could not resend — you can only resend an invitation every few minutes.",
  "invites.revokeFailed": "Could not revoke that invitation.",
  "invites.column.email": "Email",
  "invites.column.status": "Status",
  "invites.column.sent": "Sent",
  "invites.empty": "No one invited yet.",
  "invites.resend": "Resend",
  "invites.revoke": "Revoke",
  "invites.sentAt": " · {date}",
  "invites.selfRegistered": "Self-registered",
  "invites.access.heading": "Who can take part",
  "invites.access.public": "Anyone with the link can join",
  "invites.access.publicHint":
    "People enter their email on the join page and get their own link, just like an invitation. Revoked addresses stay out.",
  "invites.access.publicLink": "Join link",
  "invites.access.copy": "Copy link",
  "invites.access.copied": "Join link copied.",
  "invites.access.publicNeedsPublish": "Publish the form before sharing a join link — until then the link shows nothing.",
  "invites.access.assistant": "Participant assistant",
  "invites.access.assistantHint":
    "An AI chat beside the form that explains questions and fills in answers for the participant to check. Participants always submit themselves.",
  "invites.access.assistantUnavailable": "No participant assistant is configured for this deployment, so this setting has no effect yet.",
  "invites.access.failed": "Could not change that setting.",
  "invites.access.forbidden": "Only a signed-in person can change who can take part.",
  "invites.theme.heading": "Participant colours",
  "invites.theme.hint":
    "The palette participants see on the form, its join page and the assistant — and in your preview. Kept apart from this app's own colours so nobody mistakes one for the other.",
  "invites.theme.rose": "Rose",
  "invites.theme.emerald": "Emerald",
  "invites.theme.sky": "Sky",
  "invites.theme.amber": "Amber",
  "invites.theme.slate": "Slate",
  "invites.theme.indigo": "Indigo",

  // --- responses ------------------------------------------------------------
  "responses.meta": "{title} — responses",
  "responses.metaFallback": "Responses",
  "responses.backToBuilder": "Back to the builder",
  "responses.title": "Responses",
  "responses.invitations": "Invitations",
  "responses.analytics": "Analytics",
  "responses.csv": "CSV",
  "responses.filter.all": "All",
  "responses.filter.submitted": "Submitted",
  "responses.filter.inProgress": "In progress",
  "responses.emptyNobody": "Nobody has opened this form yet.",
  "responses.emptyInvite": "<a>Invite someone</a> and their answers — including a part-finished draft — will appear here.",
  "responses.emptyForStatus": "No responses with that status.",
  "responses.column.respondent": "Respondent",
  "responses.column.status": "Status",
  "responses.column.answered": "Answered",
  "responses.retired": "retired",
  "responses.retiredTitle": "Removed in the current version of the form",
  "responses.changed": "changed",
  "responses.changedTitle":
    "This question changed shape between versions, so answers came from different wordings",
  "responses.version": "v{version}",
  "responses.invitationRevoked": " · invitation revoked",
  "responses.answeredOf": "{answered} of {questions}",
  "responses.notStarted": "not started",
  "responses.showing":
    "Showing {from}–{to}. Select a respondent to see their answers in the order they were asked.",

  // --- one response ---------------------------------------------------------
  "response.meta": "{email} — response",
  "response.metaFallback": "Response",
  "response.allResponses": "All responses",
  "response.versionLabel": "version {version}",
  "response.invitationRevoked": "invitation revoked",
  "response.fact.opened": "Opened",
  "response.fact.lastSaved": "Last saved",
  "response.fact.submitted": "Submitted",
  "response.askAnalyst": "Ask the analyst",
  "responseAnalyst.meta": "{email} — analyst",
  "responseAnalyst.metaFallback": "Response analyst",
  "responseAnalyst.back": "Back to the response",
  "response.progress":
    "{answered} of {questions, plural, one {# question} other {# questions}} answered.",
  "response.progressDraft":
    "{answered} of {questions, plural, one {# question} other {# questions}} answered — this draft has not been submitted.",

  // --- the participant's assistant conversation, on one response ------------
  "conversation.title": "Conversation with the form assistant",
  "conversation.hint":
    "What this person asked the assistant while filling the form in. Read-only.",
  "conversation.none": "They did not use the form assistant.",
  "conversation.pick": "Conversations",
  "conversation.nth": "Conversation {n}",
  "conversation.loading": "Loading the conversation…",
  "conversation.unconfigured":
    "The form assistant is no longer configured for this deployment, so this conversation cannot be shown.",
  "transcript.progress": "The assistant showed them how far they had got.",
  "transcript.unavailable": "This card could not be shown.",
  "transcript.saved.title":
    "{count, plural, one {# answer saved to the form} other {# answers saved to the form}}",
  "transcript.saved.footer": "As the response holds them now.",

  // --- analytics ------------------------------------------------------------
  "analytics.meta": "{title} — analytics",
  "analytics.metaFallback": "Analytics",
  "analytics.allResponses": "All responses",
  "analytics.title": "Analytics",
  "analytics.responses": "Responses",
  "analytics.funnelTitle": "From invitation to answer",
  "analytics.funnel.invited": "Invited",
  "analytics.funnel.opened": "Opened the email",
  "analytics.funnel.started": "Started the form",
  "analytics.funnel.submitted": "Submitted",
  "analytics.inProgress":
    "{count, plural, one {# person is} other {# people are}} part-way through a draft.",
  "analytics.publishFirst": "Publish a version of this form to see per-question results.",
  "analytics.retired": "retired",
  "analytics.diverged":
    "This question changed between versions of the form — its type or its options are not the same for everyone below. The counts still group by option, not by wording, so a renamed option stays one bar.",
  "analytics.stat.median": "Median",
  "analytics.stat.average": "Average",
  "analytics.stat.lowest": "Lowest",
  "analytics.stat.highest": "Highest",
  "analytics.dateRange": "Between {min} and {max}",
  "analytics.answeredOfSubmitted": "Answered, of submitted responses",
  "analytics.answeredOfReached": "Answered, of everyone who reached it",
  "analytics.ofReached": "of {reached}",
  "analytics.barTitle": "{label}: {n} of {total}",
  "analytics.meterTitle": "{value} of {of}",
  "analytics.noAnswers": "No answers yet.",

  // --- submissions overview -------------------------------------------------
  "submissions.meta": "Submissions",
  "submissions.title": "Submissions",
  "submissions.empty": "Nothing submitted yet.",
  "submissions.total":
    "{count, plural, one {# submitted response} other {# submitted responses}} across your forms.",
  "submissions.noForms": "No forms yet.",
  "submissions.buildOne": "<a>Build and publish one</a> to start collecting.",
  "submissions.column.form": "Form",
  "submissions.column.status": "Status",
  "submissions.column.submitted": "Submitted",
  "submissions.column.inProgress": "In progress",
  "submissions.column.closes": "Closes",
  "submissions.noClosingDate": "no closing date",

  // --- projects list --------------------------------------------------------
  "projects.meta": "Projects",
  "projects.title": "Projects",
  "projects.blurb":
    "A board for what happens after a submission arrives. Invitations become cards, the first few columns keep themselves up to date, and everything past that is yours to move.",
  "projects.newBoard": "New board",
  "projects.name": "Name",
  "projects.namePlaceholder": "Autumn hiring",
  "projects.create": "Create",
  "projects.creating": "Creating…",
  "projects.startFrom": "Start from",
  "projects.templateNote":
    "A template is copied, not linked — editing it later leaves boards already running alone.",
  "projects.emptyBoard.title": "Empty board",
  "projects.emptyBoard.detail":
    "No columns yet. You add them, and choose which lifecycle statuses each one absorbs.",
  "projects.builtIn": "built in",
  "projects.empty": "No boards yet.",
  "projects.createFailed": "That did not work.",
  "projects.counts":
    "{cards, plural, one {# card} other {# cards}} · {forms, plural, one {# form} other {# forms}}",

  // --- board ----------------------------------------------------------------
  "board.metaFallback": "Board",
  "board.summary":
    "{cards, plural, one {# card} other {# cards}} across {forms, plural, one {# form} other {# forms}}",
  "board.backToBoards": "All boards",
  "board.allForms": "All forms",
  "board.allTags": "All tags",
  "board.settings": "Settings",
  "board.noForms": "No forms feed this board yet. <a>Attach one</a> and everyone already invited becomes a card.",
  "board.tray.title": "Not on the board",
  "board.tray.description":
    "Their status is hidden on this board. Map it to a column in settings to bring them back.",
  "board.auto": "auto",
  "board.autoTitle": "Cards arrive here on their own",
  "board.pinnedTitle": "Moved by hand; no longer tracked automatically",
  "board.trayDropRefused": "Cards leave the board on their own when a status is hidden.",
  "board.moveStale": "Somebody moved that card first — reload to see where it went.",
  "board.moveFailed": "Could not move that card.",
  "board.addColumn": "Add a column",
  "board.columnMenu": "Column actions",
  "board.renameColumn": "Rename",
  "board.deleteColumn": "Delete column",
  "board.lastColumn": "The last column cannot be deleted",
  "board.moveCardsTo":
    "{count, plural, =0 {Nothing to move. Delete it:} one {Move its # card to:} other {Move its # cards to:}}",
  // The destination clause lives *inside* every plural branch. Hoisting it out
  // reads fine at one and two and dangles at zero — "It holds no cards. to
  // “Offer”." — which is exactly what the empty column this was tested on said.
  "board.deleteConfirm":
    "Delete “{name}”? {count, plural, =0 {It holds no cards.} one {Its # card moves to “{target}”.} other {Its # cards move to “{target}”.}}",
  // An archived system column also gives up the statuses it absorbed, and the
  // resync that follows sends those cards to the tray rather than to the chosen
  // column. Only cards somebody had already placed by hand land where the menu
  // says, so promising the destination flatly would be a lie.
  "board.deleteAutoConfirm":
    "Delete “{name}”?\n\nThis is an automatic column, so the states it absorbs stop having one, and cards still tracked automatically drop into the tray until you give those states a column in settings. {count, plural, =0 {It holds no cards.} one {Its # card moves to “{target}” only if it was put there by hand.} other {Its # cards move to “{target}” only if they were put there by hand.}}\n\nContinue?",
  "board.deleteColumnFailed": "Could not delete that column.",
  "board.orderStale":
    "Somebody changed the columns first — reload before rearranging them.",
  "board.orderFailed": "Could not save the new column order.",
  "board.minimize": "Minimize",
  "board.minimized": "Minimized:",
  "board.expandAll": "Expand all",
  "board.renameBoard": "Click to rename this board",
  "board.expandLane":
    "{name} — {count, plural, =0 {no cards} one {# card} other {# cards}}, minimized. Click to expand.",

  // --- card panel -----------------------------------------------------------
  "card.openFailed": "Could not open that card.",
  "card.patchFailed": "That change did not stick.",
  "card.noteFailed": "Could not save that note.",
  "card.noteDeleteFailed": "Could not delete that note.",
  "card.where": "{form} · in {stage} for {dwell}",
  "card.offBoard": "off the board",
  "card.removedColumn": "a removed column",
  "card.trackedAutomatically": "tracked automatically",
  "card.trackAgain": "Track automatically again",
  "card.priority": "Priority",
  "card.labels": "Tags",
  "card.noTags": "This board has no tags yet.",
  "card.tagCard": "Tag this card",
  "card.viewResponse": "View response",
  "card.manageTags": "Manage tags",
  "card.notes": "Notes",
  "card.addNote": "Add note",
  "card.notePlaceholder": "Add a note…",
  "card.deleteNote": "Delete note",
  "card.history": "History",
  "card.historyArrived": "arrived in {stage}",
  "card.historyMoved": "{from} → {to}",
  "card.bySystem": "automatic",

  // --- board settings -------------------------------------------------------
  "projectSettings.meta": "{name} — settings",
  "projectSettings.metaFallback": "Board settings",
  "projectSettings.title": "Board settings",
  "projectSettings.backToBoard": "Back to the board",
  "projectSettings.board.title": "This board",
  "projectSettings.board.body":
    "The name is how this board appears in the list and at the top of the board itself. Nobody outside your team ever sees either.",
  "projectSettings.board.name": "Name",
  "projectSettings.board.description": "Description",
  "projectSettings.board.descriptionPlaceholder": "What this board is for",
  "projectSettings.board.renameFailed": "Could not save that change.",
  "projectSettings.automatic.body":
    "Four states are kept up to date for you. Give one to a column and cards arrive there by themselves; give the same column several to combine them. A state in no column keeps those people off the board entirely — they stay in the tray, with their notes.",
  "projectSettings.columns": "Columns",
  "projectSettings.arrivesHere": "Arrives here:",
  "projectSettings.byHandOnly": "by hand only",
  "projectSettings.stopAbsorbing": "Stop putting these cards here",
  "projectSettings.absorbAnother": "Send another state to this column",
  "projectSettings.currentlyIn": "currently in {column}",
  "projectSettings.hiddenStatuses":
    "Not on the board: {statuses}. Those cards sit in the tray until a column takes them.",
  "projectSettings.addColumn": "Add a column",
  "projectSettings.columnPlaceholder": "Interview",
  "projectSettings.tags.title": "Tags",
  "projectSettings.tags.body":
    "Your own labels for cards on this board — anything the columns do not already say. Tags belong to this board, so two boards can use the same word for different things.",
  "projectSettings.tags.empty": "No tags yet.",
  "projectSettings.tags.add": "Add a tag",
  "projectSettings.tags.placeholder": "Needs documents",
  "projectSettings.tags.colour": "Colour",
  "projectSettings.tags.delete": "Delete tag",
  "projectSettings.tags.usage": "{count, plural, =0 {on no cards} one {on # card} other {on # cards}}",
  "projectSettings.tags.deleteConfirm":
    "Deleting “{name}” takes it off {cards, plural, =0 {no cards} one {# card} other {# cards}}. The cards themselves stay. Continue?",
  "projectSettings.tags.addFailed": "Could not add that tag.",
  "projectSettings.tags.updateFailed": "Could not change that tag.",
  "projectSettings.tags.deleteFailed": "Could not delete that tag.",
  "projectSettings.forms.title": "Forms feeding this board",
  "projectSettings.forms.body":
    "Attaching one backfills a card for everyone already invited, with the history they would have had.",
  "projectSettings.forms.cards": "{count, plural, one {# card} other {# cards}}",
  "projectSettings.detach": "Detach",
  // Dwell is measured over visits that have ended: counting cards still sitting
  // in a column would drag the median toward zero exactly when one is backing up.
  "projectSettings.metric.now": "{count} now",
  "projectSettings.metric.ever": "{count} ever entered",
  "projectSettings.metric.noVisits": "no completed visits yet",
  "projectSettings.metric.median": "median {duration} over {count}",
  "projectSettings.remapFailed": "Could not change that mapping.",
  "projectSettings.renameFailed": "Could not rename that column.",
  "projectSettings.addColumnFailed": "Could not add that column.",
  "projectSettings.attachFailed": "Could not attach that form.",
  // One message, not three concatenated fragments: the count of notes decides
  // whether a clause exists at all, which a translator has to be able to move.
  "projectSettings.detachConfirm":
    "Taking “{title}” off this board deletes {cards, plural, one {# card} other {# cards}}{notes, plural, =0 {} one { and # note} other { and # notes}}, which cannot be recovered.\n\nThe responses themselves are untouched. Continue?",

  // --- team -----------------------------------------------------------------
  "team.meta": "Team",
  "team.title": "Team",
  "team.blurb":
    "Everyone in this organization can build and edit its forms. Admins can additionally invite people and change roles.",

  // --- settings -------------------------------------------------------------
  "settings.meta": "Settings",
  "settings.title": "Settings",
  "settings.org.title": "This organization",
  "settings.org.name": "Organization",
  "settings.org.role": "Your role",
  "settings.org.activeForms": "Active forms",
  "settings.language.title": "Language",
  "settings.language.body":
    "Changes the application for you only. Questions you write are never translated — they stay in the language you type them in.",
  "settings.language.save": "Save",
  "settings.language.saved": "Language updated.",
  "settings.notYet.title": "Not configurable yet",
  "settings.notYet.sender": "Sender address and reminder schedule for participant invites",
  "settings.notYet.uploads": "File upload limits and accepted types",
  "settings.notYet.retention": "Data retention and deletion of participant responses",
  "settings.manageUnder": "Rename the organization or manage members under <a>Team</a>.",

  // --- answers --------------------------------------------------------------
  "answer.yes": "Yes",
  "answer.no": "No",
  "answer.skipped": "Skipped",
  "answer.nothingChosen": "Nothing chosen",
  "answer.deletedFile": "Deleted file",
  "answer.fileCount": "{count, plural, one {# file} other {# files}}",
  // --- search ---------------------------------------------------------------
  //
  // Two indexes, and the copy has to keep saying so. "No matches" and "there is
  // no index" are different sentences; so are "we did not search that half" and
  // "we searched it and found nothing".
  "search.meta": "Search",
  "search.title": "Search",
  "search.subtitle": "Forms, and what people wrote in them",
  "search.placeholder": "Search forms and responses",
  "search.submit": "Search",
  "search.prompt": "Search your forms by title or question, and your responses by what people wrote and uploaded.",
  "search.tooShort": "Type at least {n} characters.",
  "search.scope.all": "All",
  "search.scope.forms": "Forms",
  "search.scope.responses": "Responses",
  "search.forms.heading": "Forms",
  "search.forms.none": "No form title or published question matches.",
  "search.forms.notSearched": "You do not have permission to search forms.",
  "search.forms.questions": "{n, plural, =0 {} one {Question: {labels}} other {Questions: {labels}}}",
  "search.responses.heading": "Responses",
  "search.responses.none": "Nothing in the indexed responses matches.",
  "search.responses.unavailable": "Document search is not set up on this deployment, so nothing has been indexed.",
  "search.responses.notSearched": "You do not have permission to search responses.",
  "search.morePassages": "{n, plural, one {# more passage} other {# more passages}}",
  "search.archived": "Archived",
  "search.scopedToForm": "In {title}",
  "search.clearScope": "Search all forms instead",
  "search.previous": "Previous",
  "search.next": "Next",
  "search.inResponses": "Search responses",
  "search.matches": "{n, plural, =0 {No responses match} one {# of {total} responses match} other {# of {total} responses match}}",
  "search.cardMatches": "{n, plural, =0 {No cards match} one {# of {total} cards match} other {# of {total} cards match}}",
  "search.clear": "Clear search",
  "nav.search": "Search",
  "editor.bold": "Bold",
  "editor.italic": "Italic",
  "editor.strike": "Strikethrough",
  "editor.code": "Inline code",
  "editor.link": "Link",
  "editor.linkUrl": "Link address",
  "editor.linkApply": "Apply",
  "editor.linkRemove": "Remove link",
  "editor.bulletList": "Bulleted list",
  "editor.orderedList": "Numbered list",
  "editor.quote": "Quote",
  "editor.rule": "Divider",
  "editor.table": "Insert table",
  "editor.source": "Edit markdown source",
  "editor.expand": "Expand editor",
  "editor.row": "Row",
  "editor.column": "Column",
  "editor.rowAdd": "Add row",
  "editor.rowDelete": "Delete row",
  "editor.colAdd": "Add column",
  "editor.colDelete": "Delete column",
  "editor.tableDelete": "Delete table",
} as const;
