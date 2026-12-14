// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown as MarkdownExtension } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import {
  Bold,
  Code,
  FileCode,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Maximize2,
  Minus,
  Plus,
  Quote,
  SeparatorHorizontal,
  Strikethrough,
  Table as TableIcon,
  Trash2,
} from "lucide-react";
import { useIntl } from "react-intl";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "~/components/ui/sheet";
import { Textarea } from "~/components/ui/textarea";
import type { en } from "~/i18n/en";
import { cn } from "~/lib/utils";

/**
 * A WYSIWYG editor whose value is markdown -- for the descriptions that
 * `Markdown` renders. The stored text stays markdown so an LLM can read and
 * write it as easily as a person edits it here; the editor is only a nicer way
 * to produce it.
 *
 * The schema is held to what `Markdown` draws, so nothing typed here vanishes
 * on the participant's page: no underline (markdown has no syntax for it) and
 * no images. Headings and code blocks have no button but still parse, so a
 * description an LLM wrote with them survives being opened and edited here.
 *
 * `breaks` matches the renderer's `remark-breaks`: a single newline in the
 * stored text is a line break, in the editor as on the page.
 *
 * The value is only re-serialized when the author edits. Opening a description
 * never rewrites it, so `_italic_` written by hand stays `_italic_` until
 * someone actually changes the text.
 *
 * The properties panel is 320px wide, which is fine for a sentence and
 * cramped for a page of guidance with a table in it. The toolbar's expand
 * button opens the same document in a wide sheet. The two are separate editors
 * over one value, each picking up the other's edits through `value`; the
 * inline one stays mounted underneath so it is current when the sheet closes.
 */
export function MarkdownEditor({
  value,
  onChange,
  placeholder,
  "aria-label": ariaLabel,
  context,
}: {
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  "aria-label"?: string;
  /** What this text describes -- a section's title, say. Shown under the
   *  expanded editor's heading, so it is clear what is being edited. */
  context?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const surface = { value, onChange, placeholder, "aria-label": ariaLabel };
  return (
    <>
      <EditorSurface {...surface} onExpand={() => setExpanded(true)} />
      <Sheet open={expanded} onOpenChange={setExpanded}>
        {/* Full width on a phone; on anything larger, wide enough for a table
            without leaving the canvas behind it out of sight. */}
        <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
          <SheetHeader className="pr-12">
            <SheetTitle>{ariaLabel}</SheetTitle>
            {context ? <SheetDescription className="truncate">{context}</SheetDescription> : null}
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
            {/* Mounted only while open, so it starts from the current value. */}
            {expanded ? <EditorSurface {...surface} fill /> : null}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

function EditorSurface({
  value,
  onChange,
  placeholder,
  "aria-label": ariaLabel,
  fill = false,
  onExpand,
}: {
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  "aria-label"?: string;
  /** Take the parent's height and scroll inside, rather than grow with the
   *  text: the toolbar stays in reach however long the document gets. */
  fill?: boolean;
  onExpand?: () => void;
}) {
  const [source, setSource] = useState(false);
  // The last markdown this editor produced. A `value` that differs from it
  // came from outside -- another tab, the assistant -- and replaces the
  // document; one that matches is this editor's own echo and must not, or
  // every keystroke would reset the cursor.
  const emitted = useRef(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const editor = useEditor({
    // Server rendering has no DOM to build the view in.
    immediatelyRender: false,
    autofocus: fill ? "end" : false,
    extensions: [
      StarterKit.configure({
        underline: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder: placeholder ?? "" }),
      MarkdownExtension.configure({ markedOptions: { gfm: true, breaks: true } }),
    ],
    // An empty string is read as HTML, not markdown; start empty instead.
    content: value || undefined,
    contentType: "markdown",
    editorProps: {
      attributes: {
        class: cn(DOCUMENT, "px-2.5 py-2 outline-none", fill ? "min-h-full" : "min-h-20"),
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        "aria-multiline": "true",
        role: "textbox",
      },
    },
    onUpdate: ({ editor }) => {
      const md = editor.isEmpty ? "" : readableEntities(editor.getMarkdown()).trim();
      emitted.current = md;
      onChangeRef.current(md);
    },
  });

  useEffect(() => {
    if (!editor || value === emitted.current) return;
    emitted.current = value;
    editor.commands.setContent(value || "", {
      contentType: value ? "markdown" : undefined,
      emitUpdate: false,
    });
  }, [editor, value]);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
        fill && "flex min-h-0 flex-1 flex-col",
      )}
    >
      <Toolbar editor={editor} source={source} onSourceChange={setSource} onExpand={onExpand} />
      {source ? (
        <Textarea
          value={value}
          // `emitted` is left alone, so the effect above hands this text to
          // the rich view when the author switches back.
          onChange={(e) => onChange(e.target.value)}
          aria-label={ariaLabel}
          placeholder={placeholder}
          className={cn(
            "rounded-none border-0 font-mono text-xs focus-visible:ring-0 md:text-xs dark:bg-transparent",
            fill ? "min-h-0 flex-1 resize-none field-sizing-fixed" : "min-h-20",
          )}
        />
      ) : (
        <EditorContent
          editor={editor}
          className={cn(fill && "min-h-0 flex-1 overflow-y-auto [&>.ProseMirror]:min-h-full")}
        />
      )}
      {!source && editor ? <TableBar editor={editor} /> : null}
    </div>
  );
}

/**
 * Tiptap writes every `&`, `<` and `>` in text as an HTML entity, so
 * "Eligibility & Application" is stored as "Eligibility &amp; Application".
 * Correct, but it is noise to anyone -- or any LLM -- reading the markdown,
 * and markdown only needs the entity where the bare character would mean
 * something:
 *
 *   * `&` before what looks like an entity (`&copy;` typed as text),
 *   * `<` before a letter, `/`, `!` or `?` -- the start of a tag or autolink,
 *   * `>` at the start of a line, even inside quote and list markers, where
 *     it would open a blockquote.
 *
 * Everywhere else the entity goes back to its character. Code is left alone:
 * Tiptap does not encode inside it, so an `&amp;` there is what was typed.
 */
function readableEntities(md: string): string {
  return md
    .split(/((?<!\\)```[\s\S]*?```|(?<!\\)`[^`\n]*`)/)
    .map((part, i) =>
      // Odd parts are the code the split captured.
      i % 2
        ? part
        : part
            .replace(/&amp;(?!#?[a-zA-Z0-9]+;)/g, "&")
            .replace(/&lt;(?![a-zA-Z/!?])/g, "<")
            .replace(/&gt;/g, (entity, offset: number, text: string) => {
              const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
              return /^[ \t]*((>|[-*+]|\d+[.)])[ \t]*)*$/.test(before) ? entity : ">";
            }),
    )
    .join("");
}

/**
 * The document's typography, mirrored from `Markdown` so an author sees what
 * a participant will. ProseMirror draws its own elements, so this styles them
 * by selector rather than by component.
 */
const DOCUMENT = cn(
  "text-sm break-words [&>*+*]:mt-2",
  "[&_a]:font-medium [&_a]:underline [&_a]:underline-offset-4",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li+li]:mt-1",
  "[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:italic",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em]",
  "[&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-2 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_hr]:border-border",
  "[&_h1]:font-medium [&_h2]:font-medium [&_h3]:font-medium [&_h4]:font-medium [&_h5]:font-medium [&_h6]:font-medium",
  // Tables scroll sideways rather than squeezing a column to one letter.
  "[&_.tableWrapper]:overflow-x-auto",
  "[&_table]:w-full [&_table]:border-collapse [&_table]:text-xs",
  "[&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_td]:min-w-16",
  "[&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_th]:align-top [&_th]:min-w-16",
  "[&_.selectedCell]:bg-primary/10",
  // The placeholder is the first empty paragraph's `data-placeholder`.
  "[&_p.is-editor-empty:first-child]:before:pointer-events-none [&_p.is-editor-empty:first-child]:before:float-left [&_p.is-editor-empty:first-child]:before:h-0 [&_p.is-editor-empty:first-child]:before:text-muted-foreground [&_p.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]",
);

type MessageId = keyof typeof en;

function Toolbar({
  editor,
  source,
  onSourceChange,
  onExpand,
}: {
  editor: Editor | null;
  source: boolean;
  onSourceChange: (source: boolean) => void;
  /** Absent in the expanded editor, which has nowhere bigger to go. */
  onExpand?: () => void;
}) {
  const [linking, setLinking] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor
        ? {
            bold: editor.isActive("bold"),
            italic: editor.isActive("italic"),
            strike: editor.isActive("strike"),
            code: editor.isActive("code"),
            link: editor.isActive("link"),
            bulletList: editor.isActive("bulletList"),
            orderedList: editor.isActive("orderedList"),
            blockquote: editor.isActive("blockquote"),
            table: editor.isActive("table"),
          }
        : null,
  });

  const off = source || !editor || !state;
  const chain = () => editor!.chain().focus();

  return (
    <div className="border-b border-input bg-muted/40">
      <div role="toolbar" className="flex flex-wrap items-center gap-0.5 p-1">
        <Tool label="editor.bold" icon={Bold} active={state?.bold} disabled={off}
          onClick={() => chain().toggleBold().run()} />
        <Tool label="editor.italic" icon={Italic} active={state?.italic} disabled={off}
          onClick={() => chain().toggleItalic().run()} />
        <Tool label="editor.strike" icon={Strikethrough} active={state?.strike} disabled={off}
          onClick={() => chain().toggleStrike().run()} />
        <Tool label="editor.code" icon={Code} active={state?.code} disabled={off}
          onClick={() => chain().toggleCode().run()} />
        <Tool label="editor.link" icon={LinkIcon} active={state?.link || linking} disabled={off}
          onClick={() => setLinking((l) => !l)} />
        <Divider />
        <Tool label="editor.bulletList" icon={List} active={state?.bulletList} disabled={off}
          onClick={() => chain().toggleBulletList().run()} />
        <Tool label="editor.orderedList" icon={ListOrdered} active={state?.orderedList} disabled={off}
          onClick={() => chain().toggleOrderedList().run()} />
        <Tool label="editor.quote" icon={Quote} active={state?.blockquote} disabled={off}
          onClick={() => chain().toggleBlockquote().run()} />
        <Tool label="editor.rule" icon={SeparatorHorizontal} disabled={off}
          onClick={() => chain().setHorizontalRule().run()} />
        <Tool label="editor.table" icon={TableIcon} active={state?.table} disabled={off || state?.table}
          onClick={() => chain().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()} />
        <div className="ml-auto" />
        <Tool label="editor.source" icon={FileCode} active={source} disabled={!editor}
          onClick={() => {
            setLinking(false);
            onSourceChange(!source);
          }} />
        {onExpand ? (
          <Tool label="editor.expand" icon={Maximize2} disabled={!editor} onClick={onExpand} />
        ) : null}
      </div>
      {linking && editor && !source ? (
        <LinkBar editor={editor} onDone={() => setLinking(false)} />
      ) : null}
    </div>
  );
}

function LinkBar({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const intl = useIntl();
  const [href, setHref] = useState<string>(() => editor.getAttributes("link").href ?? "");

  const apply = () => {
    const url = href.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!url) {
      chain.unsetLink().run();
    } else if (editor.state.selection.empty && !editor.isActive("link")) {
      // Nothing selected to turn into a link: the address is its own text.
      chain.insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] }).run();
    } else {
      chain.setLink({ href: url }).run();
    }
    onDone();
  };

  return (
    <form
      className="flex items-center gap-1 border-t border-input p-1"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <Input
        autoFocus
        type="url"
        value={href}
        onChange={(e) => setHref(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onDone();
            editor.commands.focus();
          }
        }}
        placeholder="https://…"
        aria-label={intl.formatMessage({ id: "editor.linkUrl" })}
        className="h-7 text-xs md:text-xs"
      />
      <Button type="submit" size="sm">
        {intl.formatMessage({ id: "editor.linkApply" })}
      </Button>
      {editor.isActive("link") ? (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={intl.formatMessage({ id: "editor.linkRemove" })}
          title={intl.formatMessage({ id: "editor.linkRemove" })}
          onClick={() => {
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
            onDone();
          }}
        >
          <Trash2 />
        </Button>
      ) : null}
    </form>
  );
}

/**
 * Row and column controls, shown only while the cursor is in a table. Icons
 * rather than words: the properties panel is 320px wide, and five labelled
 * buttons wrapped onto three lines there.
 */
function TableBar({ editor }: { editor: Editor }) {
  const intl = useIntl();
  const inTable = useEditorState({ editor, selector: ({ editor }) => editor.isActive("table") });
  if (!inTable) return null;
  const chain = () => editor.chain().focus();
  return (
    <div className="flex items-center gap-0.5 border-t border-input bg-muted/40 p-1">
      <span className="px-1 text-xs text-muted-foreground">
        {intl.formatMessage({ id: "editor.row" })}
      </span>
      <Tool label="editor.rowAdd" icon={Plus} onClick={() => chain().addRowAfter().run()} />
      <Tool label="editor.rowDelete" icon={Minus} onClick={() => chain().deleteRow().run()} />
      <Divider />
      <span className="px-1 text-xs text-muted-foreground">
        {intl.formatMessage({ id: "editor.column" })}
      </span>
      <Tool label="editor.colAdd" icon={Plus} onClick={() => chain().addColumnAfter().run()} />
      <Tool label="editor.colDelete" icon={Minus} onClick={() => chain().deleteColumn().run()} />
      <div className="ml-auto" />
      <Tool label="editor.tableDelete" icon={Trash2} onClick={() => chain().deleteTable().run()} />
    </div>
  );
}

function Tool({
  label,
  icon: Icon,
  active = false,
  disabled,
  onClick,
}: {
  label: MessageId;
  icon: React.ComponentType;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const intl = useIntl();
  const text = intl.formatMessage({ id: label });
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={text}
      aria-pressed={active}
      title={text}
      disabled={disabled}
      // Toolbar clicks must not take focus from the document, or the
      // selection they act on is gone by the time they run.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="aria-pressed:bg-primary/10 aria-pressed:text-primary"
    >
      <Icon />
    </Button>
  );
}

function Divider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />;
}
