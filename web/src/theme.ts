import "./settings";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { texMarks } from "./rules";

// Every colour is a CSS variable, so themes and the Settings panel can change them live.
// CodeMirror's built-in light/dark rules are more specific than the ones below, so the
// important editor surfaces are also set with !important in settings.css.

const theme = EditorView.theme({
  "&": { color: "var(--ed-text)", backgroundColor: "var(--ed-bg)" },
  ".cm-content": { caretColor: "var(--ed-caret)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ed-caret)" },
  ".cm-selectionMatch": { backgroundColor: "var(--ed-match-soft)" },
  ".cm-activeLine": { backgroundColor: "var(--ed-line)" },
  ".cm-gutters": {
    backgroundColor: "var(--ed-gutter-bg)",
    color: "var(--ed-gutter-text)",
    border: "none",
    borderRight: "1px solid var(--border)",
  },
  // The box uses the interface's "selected" colour; the number uses --ed-gutter-active.
  ".cm-activeLineGutter": {
    backgroundColor: "var(--active)",
    color: "var(--ed-gutter-active)",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--ed-match)",
    outline: "1px solid var(--syn-num)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--ed-match-strong)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--active)",
    color: "var(--text)",
  },
});

// Base colours from the LaTeX mode. The finer categories (preamble, environments,
// braces, ...) are added by rules.ts and win over these.
const highlight = HighlightStyle.define([
  { tag: t.tagName, color: "var(--syn-cmd)" },
  { tag: t.keyword, color: "var(--syn-math)" },
  { tag: t.special(t.variableName), color: "var(--syn-math)" },
  { tag: t.number, color: "var(--syn-num)" },
  { tag: t.atom, color: "var(--syn-num)" },
  { tag: t.bracket, color: "var(--syn-brace)" },
  { tag: t.string, color: "var(--syn-ref)" },
  { tag: t.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.invalid, color: "var(--syn-error)", textDecoration: "underline" },
]);

export const jacarandaEditor: Extension[] = [theme, syntaxHighlighting(highlight), texMarks];
