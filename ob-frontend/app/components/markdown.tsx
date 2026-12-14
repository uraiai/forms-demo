// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "cn";

/**
 * Markdown for what an author writes *about* a form: its description and each
 * section's. The builder canvas, the preview and the participant's page all
 * render through this, so the three can never disagree about what a
 * description looks like.
 *
 * Author text reaches a stranger's browser, so the rules are about safety
 * first and looks second:
 *
 *   * **No raw HTML.** `skipHtml` drops it outright, rather than escaping it
 *     into visible `<b>` noise. react-markdown builds React elements and never
 *     touches `innerHTML`, so there is no string to inject into either.
 *   * **A short list of elements.** Paragraphs, emphasis, links, lists, quotes,
 *     code and tables. No images -- a description that loads a remote image
 *     tells its host who opened the form, and when. Anything else is unwrapped
 *     to its text, not deleted. A table scrolls sideways inside its own box
 *     rather than squeezing its columns to fit a phone.
 *   * **Links are the library's safe default** -- `http`, `https`, `mailto`
 *     and relative -- and open in a new tab, so following one does not leave a
 *     half-filled form behind.
 *
 * A single newline is a line break (`remark-breaks`). Authors type these in a
 * textarea, and a line they broke by hand should stay broken; strict
 * CommonMark would join it to the next one. A literal `<br>` is a line break
 * too, and the one exception to "no raw HTML": a GFM table cell has no other
 * way to hold two lines, so both the editor and LLMs write it there.
 *
 * Headings are allowed but drawn as bold paragraphs: a `#` inside a section's
 * description must not outrank the section's own title in the page outline.
 */
const ALLOWED = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "a",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
];

function Heading({ children }: { children?: React.ReactNode }) {
  return <p className="font-medium text-foreground">{children}</p>;
}

const COMPONENTS: Components = {
  // `defaultUrlTransform` empties an unsafe href (`javascript:` and the like)
  // rather than dropping the link, and an `<a href="">` opening in a new tab
  // would open this page again. Its text is all that is left worth showing.
  a: ({ href, children }) =>
    !href ? (
      <span>{children}</span>
    ) : (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-foreground underline underline-offset-4"
    >
      {children}
    </a>
  ),
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 pl-3 italic">{children}</blockquote>
  ),
  code: ({ children }) => (
    <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">{children}</code>
  ),
  hr: () => <hr className="border-border" />,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className="border border-border bg-muted px-2 py-1 align-top font-medium text-foreground">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="h-7 border border-border px-2 py-1 align-top">
      {children}
    </td>
  ),
};

/**
 * mdast is only walked here, so a structural type is enough -- no need to
 * pull in `@types/mdast` and `unist-util-visit` for two small tree edits.
 */
type Tree = { type: string; tagName?: string; value?: string; children?: Tree[] };

/** `<br>` in the source becomes a real line break before `skipHtml` sees it. */
function remarkBrTags() {
  const walk = (node: Tree) => {
    node.children = node.children?.map((child) =>
      child.type === "html" && /^<br\s*\/?>$/i.test(child.value?.trim() ?? "")
        ? { type: "break" }
        : (walk(child), child),
    );
  };
  return walk;
}

/** A table cannot clip to a line or two, so a teaser leaves it out entirely. */
function rehypeDropTables() {
  const walk = (node: Tree) => {
    node.children = node.children
      ?.filter((child) => !(child.type === "element" && child.tagName === "table"))
      .map((child) => (walk(child), child));
  };
  return walk;
}

/**
 * For a description shown as a clipped teaser inside something clickable -- a
 * card on the forms list, a card in the chat. A link inside a link is invalid
 * HTML and a list does not clip, so both are unwrapped to their text and only
 * emphasis survives.
 */
const TEASER = ["p", "br", "strong", "em", "del", "code"];

const REMARK: Options["remarkPlugins"] = [remarkGfm, remarkBreaks, remarkBrTags];
const REHYPE_TEASER: Options["rehypePlugins"] = [rehypeDropTables];

/**
 * Renders `children` as markdown. The wrapper is a `div`, not a `p`, because
 * the markdown makes its own paragraphs -- so pass typography (`text-sm`,
 * `text-muted-foreground`) here instead of wrapping this in a `<p>`.
 */
export function Markdown({
  children,
  className,
  teaser = false,
}: {
  children: string;
  className?: string;
  /** Emphasis only, for a clipped preview inside a link. See `TEASER`. */
  teaser?: boolean;
}) {
  return (
    <div className={cn("space-y-2 break-words", className)}>
      <ReactMarkdown
        remarkPlugins={REMARK}
        rehypePlugins={teaser ? REHYPE_TEASER : undefined}
        allowedElements={teaser ? TEASER : ALLOWED}
        unwrapDisallowed
        skipHtml
        components={COMPONENTS}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
