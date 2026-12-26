import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import {
  Completion,
  CompletionContext,
  CompletionResult,
  snippetCompletion,
} from "@codemirror/autocomplete";
import { jacarandaEditor } from "./theme";

/** What the project contains, for argument completion. Built by main.ts. */
export interface ProjectIndex {
  labels: string[];
  cites: string[];
  /** Project-relative paths. */
  texFiles: string[];
  bibFiles: string[];
  images: string[];
}

export const emptyIndex = (): ProjectIndex => ({
  labels: [],
  cites: [],
  texFiles: [],
  bibFiles: [],
  images: [],
});

// ---------- scanning ----------

export const scanLabels = (text: string): string[] =>
  [...text.matchAll(/\\label\{([^}\s]+)\}/g)].map((m) => m[1]);

/** Citation keys: from a .bib file's entries, or from \bibitem in a .tex file. */
export function scanCites(text: string, bib: boolean): string[] {
  if (bib) {
    return [...text.matchAll(/@(\w+)\s*[{(]\s*([^,\s{}()]+)\s*,/g)]
      .filter((m) => !/^(comment|string|preamble)$/i.test(m[1]))
      .map((m) => m[2]);
  }
  return [...text.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}\s]+)\}/g)].map((m) => m[1]);
}

/** Environments opened but not yet closed in `text`, outermost first. */
function openEnvs(text: string): string[] {
  const clean = text.replace(/(^|[^\\])%.*$/gm, "$1");
  const stack: string[] = [];
  for (const m of clean.matchAll(/\\(begin|end)\{([^}]*)\}/g)) {
    if (m[1] === "begin") {
      stack.push(m[2]);
    } else {
      const i = stack.lastIndexOf(m[2]);
      if (i >= 0) stack.length = i;
    }
  }
  return stack;
}

const customEnvs = (text: string): string[] =>
  [...text.matchAll(/\\(?:new|renew)environment\{([^}]+)\}/g)].map((m) => m[1]);

const unique = <T>(a: T[]): T[] => [...new Set(a)];

// ---------- static data ----------

/** [label, snippet]. `${}` is a cursor stop; `${name}` is a stop with default text. */
const SNIPPETS: [string, string][] = [
  // structure
  ["\\documentclass", "\\documentclass{${article}}"],
  ["\\usepackage", "\\usepackage{${}}"],
  ["\\begin", "\\begin{${1:itemize}}\n\t${}\n\\end{${1}}"],
  ["\\end", "\\end{${}}"],
  ["\\title", "\\title{${}}"],
  ["\\author", "\\author{${}}"],
  ["\\date", "\\date{${}}"],
  ["\\part", "\\part{${}}"],
  ["\\chapter", "\\chapter{${}}"],
  ["\\section", "\\section{${}}"],
  ["\\subsection", "\\subsection{${}}"],
  ["\\subsubsection", "\\subsubsection{${}}"],
  ["\\paragraph", "\\paragraph{${}}"],
  ["\\input", "\\input{${}}"],
  ["\\include", "\\include{${}}"],
  ["\\newcommand", "\\newcommand{${\\name}}{${}}"],
  ["\\renewcommand", "\\renewcommand{${\\name}}{${}}"],
  ["\\newenvironment", "\\newenvironment{${name}}{${}}{${}}"],
  ["\\setlength", "\\setlength{${\\parindent}}{${0pt}}"],
  ["\\usetikzlibrary", "\\usetikzlibrary{${}}"],
  ["\\pagestyle", "\\pagestyle{${plain}}"],
  ["\\thispagestyle", "\\thispagestyle{${empty}}"],
  // text
  ["\\textbf", "\\textbf{${}}"],
  ["\\textit", "\\textit{${}}"],
  ["\\texttt", "\\texttt{${}}"],
  ["\\textsc", "\\textsc{${}}"],
  ["\\textrm", "\\textrm{${}}"],
  ["\\textsf", "\\textsf{${}}"],
  ["\\emph", "\\emph{${}}"],
  ["\\underline", "\\underline{${}}"],
  ["\\footnote", "\\footnote{${}}"],
  ["\\item", "\\item ${}"],
  ["\\mbox", "\\mbox{${}}"],
  ["\\verb", "\\verb|${}|"],
  ["\\hspace", "\\hspace{${}}"],
  ["\\vspace", "\\vspace{${}}"],
  ["\\rule", "\\rule{${\\linewidth}}{${0.4pt}}"],
  // references
  ["\\label", "\\label{${}}"],
  ["\\ref", "\\ref{${}}"],
  ["\\eqref", "\\eqref{${}}"],
  ["\\autoref", "\\autoref{${}}"],
  ["\\cref", "\\cref{${}}"],
  ["\\pageref", "\\pageref{${}}"],
  ["\\nameref", "\\nameref{${}}"],
  ["\\cite", "\\cite{${}}"],
  ["\\citep", "\\citep{${}}"],
  ["\\citet", "\\citet{${}}"],
  ["\\parencite", "\\parencite{${}}"],
  ["\\textcite", "\\textcite{${}}"],
  ["\\autocite", "\\autocite{${}}"],
  ["\\bibliography", "\\bibliography{${}}"],
  ["\\bibliographystyle", "\\bibliographystyle{${plain}}"],
  ["\\addbibresource", "\\addbibresource{${}}"],
  ["\\caption", "\\caption{${}}"],
  ["\\href", "\\href{${url}}{${text}}"],
  ["\\url", "\\url{${}}"],
  // figures and tables
  ["\\includegraphics", "\\includegraphics[width=${0.8\\linewidth}]{${}}"],
  ["\\multicolumn", "\\multicolumn{${2}}{${c}}{${}}"],
  ["\\multirow", "\\multirow{${2}}{${*}}{${}}"],
  ["\\cline", "\\cline{${2-3}}"],
  // math
  ["\\frac", "\\frac{${}}{${}}"],
  ["\\dfrac", "\\dfrac{${}}{${}}"],
  ["\\binom", "\\binom{${}}{${}}"],
  ["\\sqrt", "\\sqrt{${}}"],
  ["\\sum", "\\sum_{${i=1}}^{${n}}"],
  ["\\int", "\\int_{${a}}^{${b}}"],
  ["\\prod", "\\prod_{${i=1}}^{${n}}"],
  ["\\lim", "\\lim_{${x \\to \\infty}}"],
  ["\\left", "\\left${(} ${} \\right${)}"],
  ["\\mathbf", "\\mathbf{${}}"],
  ["\\mathrm", "\\mathrm{${}}"],
  ["\\mathit", "\\mathit{${}}"],
  ["\\mathcal", "\\mathcal{${}}"],
  ["\\mathbb", "\\mathbb{${}}"],
  ["\\boldsymbol", "\\boldsymbol{${}}"],
  ["\\operatorname", "\\operatorname{${}}"],
  ["\\text", "\\text{${}}"],
  ["\\hat", "\\hat{${}}"],
  ["\\bar", "\\bar{${}}"],
  ["\\vec", "\\vec{${}}"],
  ["\\tilde", "\\tilde{${}}"],
  ["\\dot", "\\dot{${}}"],
  ["\\ddot", "\\ddot{${}}"],
  ["\\overline", "\\overline{${}}"],
  ["\\underbrace", "\\underbrace{${}}_{${}}"],
  ["\\overbrace", "\\overbrace{${}}^{${}}"],
];

/** Commands with no arguments, inserted as written. */
const SYMBOLS = [
  // layout
  "maketitle", "tableofcontents", "appendix", "printbibliography", "newline", "newpage",
  "clearpage", "pagebreak", "noindent", "centering", "hline", "toprule", "midrule",
  "bottomrule", "quad", "qquad", "bigskip", "medskip", "smallskip", "hfill", "vfill",
  "linewidth", "textwidth", "columnwidth", "today", "LaTeX", "TeX", "right",
  // sizes
  "tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "LARGE",
  "huge", "Huge",
  // math symbols
  "partial", "infty", "cdot", "times", "leq", "geq", "neq", "approx", "equiv", "sim",
  "simeq", "propto", "pm", "mp", "to", "rightarrow", "Rightarrow", "leftarrow", "Leftarrow",
  "leftrightarrow", "Leftrightarrow", "mapsto", "forall", "exists", "in", "notin", "subset",
  "subseteq", "supset", "supseteq", "cup", "cap", "emptyset", "nabla", "ldots", "cdots",
  "dots", "ll", "gg", "langle", "rangle", "sin", "cos", "tan", "log", "ln", "exp", "min",
  "max", "arg", "det", "dim", "ker",
  // greek
  "alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta", "theta",
  "vartheta", "iota", "kappa", "lambda", "mu", "nu", "xi", "pi", "rho", "sigma", "tau",
  "upsilon", "phi", "varphi", "chi", "psi", "omega", "Gamma", "Delta", "Theta", "Lambda",
  "Xi", "Pi", "Sigma", "Upsilon", "Phi", "Psi", "Omega",
];

/** Suggested a little higher than the rest. */
const COMMON = new Set([
  "\\begin", "\\section", "\\subsection", "\\textbf", "\\textit", "\\emph", "\\label",
  "\\ref", "\\cite", "\\frac", "\\usepackage", "\\item", "\\includegraphics", "\\caption",
]);

const ENVIRONMENTS = [
  "document", "abstract", "itemize", "enumerate", "description", "equation", "equation*",
  "align", "align*", "aligned", "split", "gather", "gather*", "multline", "subequations",
  "cases", "matrix", "pmatrix", "bmatrix", "vmatrix", "array", "figure", "figure*", "table",
  "table*", "tabular", "center", "flushleft", "flushright", "quote", "quotation", "verbatim",
  "minipage", "tikzpicture", "axis", "theorem", "lemma", "proposition", "corollary", "proof",
  "definition", "remark", "example", "thebibliography", "frame", "lstlisting", "algorithm",
  "algorithmic",
];

const PACKAGES = [
  "amsmath", "amssymb", "amsthm", "amsfonts", "mathtools", "bm", "cancel", "physics",
  "siunitx", "graphicx", "xcolor", "tikz", "pgfplots", "hyperref", "cleveref", "url",
  "geometry", "fancyhdr", "setspace", "parskip", "titlesec", "titling", "tocloft",
  "appendix", "booktabs", "array", "tabularx", "longtable", "multirow", "makecell",
  "caption", "subcaption", "float", "wrapfig", "enumitem", "listings", "verbatim",
  "comment", "natbib", "biblatex", "csquotes", "babel", "inputenc", "fontenc", "lmodern",
  "microtype", "textcomp", "times", "mathptmx", "palatino", "helvet", "soul", "ulem",
  "lipsum", "todonotes", "tcolorbox", "algorithm", "algorithmic", "algpseudocode",
  "etoolbox", "xparse", "ifthen", "epstopdf", "pdfpages", "standalone",
];

const CLASSES = [
  "article", "report", "book", "letter", "beamer", "memoir", "amsart", "amsbook",
  "scrartcl", "scrreprt", "scrbook", "standalone", "IEEEtran",
];

// ---------- completion ----------

const commandOptions: Completion[] = (() => {
  const seen = new Set<string>();
  const out: Completion[] = [];
  for (const [label, snippet] of SNIPPETS) {
    seen.add(label);
    out.push(
      snippetCompletion(snippet, {
        label,
        type: "function",
        boost: COMMON.has(label) ? 5 : 0,
      }),
    );
  }
  for (const name of SYMBOLS) {
    const label = `\\${name}`;
    if (!seen.has(label)) out.push({ label, type: "constant" });
  }
  return out;
})();

type ArgKind = "label" | "cite" | "package" | "class" | "tex" | "image" | "bib";

const ARG_KIND: Record<string, ArgKind> = {
  ref: "label", eqref: "label", autoref: "label", cref: "label", Cref: "label",
  pageref: "label", nameref: "label", vref: "label",
  cite: "cite", citep: "cite", citet: "cite", citeauthor: "cite", citeyear: "cite",
  parencite: "cite", textcite: "cite", autocite: "cite", footcite: "cite", nocite: "cite",
  usepackage: "package", RequirePackage: "package",
  documentclass: "class",
  input: "tex", include: "tex",
  includegraphics: "image",
  bibliography: "bib", addbibresource: "bib",
};

/** Arguments that hold comma-separated lists. */
const LIST_KINDS = new Set<ArgKind>(["cite", "package", "bib"]);

const plain = (names: string[], type: string, boost = 0): Completion[] =>
  unique(names).map((label) => ({ label, type, boost }));

function makeSource(getIndex: () => ProjectIndex) {
  return (ctx: CompletionContext): CompletionResult | null => {
    // 1. \begin{ ... and \end{ ... : environment names.
    const env = ctx.matchBefore(/\\(?:begin|end)\{[A-Za-z*]*$/);
    if (env) {
      const isEnd = env.text.startsWith("\\end");
      const doc = ctx.state.doc.toString();
      const open = isEnd ? openEnvs(ctx.state.sliceDoc(0, env.from)) : [];
      const options: Completion[] = [];
      // For \end, the innermost open environment comes first.
      [...open].reverse().forEach((name, i) =>
        options.push({ label: name, type: "keyword", detail: "open", boost: 99 - i }),
      );
      options.push(...plain([...customEnvs(doc), ...ENVIRONMENTS], "keyword"));
      const seen = new Set<string>();
      return {
        from: env.from + env.text.indexOf("{") + 1,
        options: options.filter((o) => !seen.has(o.label) && !!seen.add(o.label)),
        validFor: /^[A-Za-z*]*$/,
      };
    }

    // 2. Arguments that refer to things in the project.
    const arg = ctx.matchBefore(/\\([A-Za-z]+)\*?(?:\[[^\]]*\])*\{[^{}\\]*$/);
    if (arg) {
      const name = /^\\([A-Za-z]+)/.exec(arg.text)![1];
      const kind = ARG_KIND[name];
      if (kind) {
        const index = getIndex();
        const doc = ctx.state.doc.toString();
        let options: Completion[] = [];
        switch (kind) {
          case "label":
            options = plain([...index.labels, ...scanLabels(doc)], "variable");
            break;
          case "cite":
            options = plain([...index.cites, ...scanCites(doc, false)], "constant");
            break;
          case "package":
            options = plain(PACKAGES, "namespace");
            break;
          case "class":
            options = plain(CLASSES, "type");
            break;
          case "tex":
            options = plain(index.texFiles.map((p) => p.replace(/\.tex$/i, "")), "text");
            break;
          case "image":
            options = plain(index.images, "text");
            break;
          case "bib":
            options = plain(
              name === "addbibresource"
                ? index.bibFiles
                : index.bibFiles.map((p) => p.replace(/\.bib$/i, "")),
              "text",
            );
            break;
        }
        if (options.length === 0) return null;

        // Where the word being typed starts (after `{`, or after a comma in lists).
        let start = arg.text.lastIndexOf("{") + 1;
        if (LIST_KINDS.has(kind)) start = Math.max(start, arg.text.lastIndexOf(",") + 1);
        const word = arg.text.slice(start);
        const from = arg.from + start + (word.length - word.trimStart().length);
        return { from, options, validFor: /^[^{},\\\s]*$/ };
      }
    }

    // 3. Commands after a backslash.
    const cmd = ctx.matchBefore(/\\[A-Za-z]*$/);
    if (!cmd) return null;
    if (cmd.text.length < 2 && !ctx.explicit) return null; // wait for a letter
    if (cmd.from > 0 && ctx.state.sliceDoc(cmd.from - 1, cmd.from) === "\\") return null; // `\\`
    return { from: cmd.from, options: commandOptions, validFor: /^\\[A-Za-z]*$/ };
  };
}

/** LaTeX highlighting, editor colours and context-aware autocomplete. */
export function latex(getIndex: () => ProjectIndex = emptyIndex) {
  const lang = StreamLanguage.define(stex);
  return [lang, lang.data.of({ autocomplete: makeSource(getIndex) }), jacarandaEditor];
}
