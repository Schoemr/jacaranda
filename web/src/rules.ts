import { Range, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

export type RuleKind = "command" | "environment" | "word";
export interface CustomRule {
  kind: RuleKind;
  name: string;
  color: string;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Is `name` usable for this kind of rule? (Commands: without the backslash.) */
export function validName(kind: RuleKind, name: string): boolean {
  if (kind === "command") return /^[A-Za-z@]{1,60}$/.test(name.replace(/^\\/, ""));
  if (kind === "environment") return /^[A-Za-z0-9*@_-]{1,60}$/.test(name);
  return name.length >= 1 && name.length <= 60 && !/[\r\n]/.test(name);
}

// ---------- custom rules ----------

interface Compiled {
  cls: string;
  kind: RuleKind;
  name: string;
  re: RegExp | null;
}

let compiled: Compiled[] = [];
const refresh = StateEffect.define<null>();
const views = new Set<EditorView>();

const styleEl = document.createElement("style");
styleEl.id = "jacaranda-rules";
document.head.append(styleEl);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replace the custom rules and redraw every editor. */
export function setRules(rules: CustomRule[]): void {
  compiled = [];
  let css = "";
  rules.forEach((r, i) => {
    const name = r.kind === "command" ? r.name.replace(/^\\/, "") : r.name;
    if (!validName(r.kind, name) || !HEX.test(r.color)) return;
    const cls = `cm-tex-c${i}`;
    // `html #editor` outranks the built-in category rules, so a custom rule always wins.
    css += `html #editor .${cls}, html #editor .${cls} * { color: ${r.color} !important; }\n`;
    const re =
      r.kind === "environment"
        ? null
        : new RegExp(r.kind === "command" ? `\\\\${esc(name)}(?![A-Za-z@])` : esc(name), "g");
    compiled.push({ cls, kind: r.kind, name, re });
  });
  styleEl.textContent = css;
  for (const v of views) v.dispatch({ effects: refresh.of(null) });
}

// ---------- built-in categories ----------

const PREAMBLE = [
  "documentclass", "usepackage", "RequirePackage", "usetikzlibrary", "newcommand",
  "renewcommand", "providecommand", "newenvironment", "renewenvironment", "setlength",
  "pagestyle", "thispagestyle", "bibliographystyle", "bibliography", "addbibresource",
  "input", "include",
];
/** Commands whose argument is a package or class name. */
const PKG = new Set(["documentclass", "usepackage", "RequirePackage", "usetikzlibrary"]);

const ENV_RE = /\\(begin|end)\s*\{([^{}\n]*)\}/g;
const PRE_RE = new RegExp(
  `\\\\(${PREAMBLE.join("|")})(?![A-Za-z@])\\*?(?:\\s*\\[[^\\]\\n]*\\])?(?:\\s*\\{([^{}\\n]*)\\})?`,
  "g",
);
const REF_RE =
  /\\(?:label|ref|eqref|autoref|cref|Cref|vref|pageref|nameref|cite[a-zA-Z]*|parencite|textcite|autocite|footcite|nocite)\*?(?:\[[^\]\n]*\])*\{([^{}\n]*)\}/g;
const SECTION_RE =
  /\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?![A-Za-z@])/g;

const marks = new Map<string, Decoration>();
function mark(cls: string): Decoration {
  let d = marks.get(cls);
  if (!d) {
    d = Decoration.mark({ class: cls });
    marks.set(cls, d);
  }
  return d;
}

/** Index of the first unescaped `%`, or the line length. */
function commentStart(t: string): number {
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "\\") i++;
    else if (c === "%") return i;
  }
  return t.length;
}

function scanLine(text: string, base: number, out: Range<Decoration>[]): void {
  const code = text.slice(0, commentStart(text));
  if (!code.trim()) return;
  const add = (cls: string, a: number, b: number) => {
    if (b > a) out.push(mark(cls).range(base + a, base + b));
  };

  // \begin{...} and \end{...}
  for (const m of code.matchAll(ENV_RE)) {
    const s = m.index ?? 0;
    const cmdEnd = s + 1 + m[1].length;
    add("cm-tex-envcmd", s, cmdEnd);
    const nameStart = code.indexOf("{", cmdEnd) + 1;
    const name = m[2];
    add(name.trim() === "document" ? "cm-tex-doc" : "cm-tex-envname", nameStart, nameStart + name.length);
    for (const c of compiled) {
      if (c.kind === "environment" && c.name === name.trim()) {
        add(c.cls, nameStart, nameStart + name.length);
      }
    }
  }

  // \documentclass, \usepackage, \newcommand ...
  for (const m of code.matchAll(PRE_RE)) {
    const s = m.index ?? 0;
    add("cm-tex-preamble", s, s + 1 + m[1].length);
    if (PKG.has(m[1]) && m[2] !== undefined) {
      const argEnd = s + m[0].length - 1;
      add("cm-tex-package", argEnd - m[2].length, argEnd);
    }
  }

  // \label{x}, \ref{x}, \cite{x}
  for (const m of code.matchAll(REF_RE)) {
    if (!m[1]) continue;
    const end = (m.index ?? 0) + m[0].length - 1;
    add("cm-tex-ref", end - m[1].length, end);
  }

  // \section, \chapter ...
  for (const m of code.matchAll(SECTION_RE)) {
    const s = m.index ?? 0;
    add("cm-tex-section", s, s + m[0].length);
  }

  // { } and [ ]
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "{" || c === "}") add("cm-tex-brace", i, i + 1);
    else if (c === "[" || c === "]") add("cm-tex-bracket", i, i + 1);
  }

  // custom commands and words
  for (const c of compiled) {
    if (!c.re) continue;
    for (const m of code.matchAll(c.re)) {
      const s = m.index ?? 0;
      add(c.cls, s, s + m[0].length);
    }
  }
}

function build(view: EditorView): DecorationSet {
  const out: Range<Decoration>[] = [];
  const done = new Set<number>();
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (!done.has(line.number)) {
        done.add(line.number);
        if (line.length <= 4000) scanLine(line.text, line.from, out);
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(out, true);
}

export const texMarks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(readonly view: EditorView) {
      views.add(view);
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.transactions.some((tr) => tr.effects.some((e) => e.is(refresh)))
      ) {
        this.decorations = build(u.view);
      }
    }
    destroy() {
      views.delete(this.view);
    }
  },
  { decorations: (v) => v.decorations },
);
