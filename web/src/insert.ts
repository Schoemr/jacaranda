import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Entry } from "./api";
import { scanCites } from "./latex";
import type { ProjectIndex } from "./latex";
import { el, icon, popupItems, showDialog, showPopup } from "./ui";

export interface InsertCtx {
  view: EditorView;
  /** True when a .tex file is open; otherwise shows a message and returns false. */
  ready(): boolean;
  index(): ProjectIndex;
  entries(): Entry[];
  setStatus(msg: string, isError?: boolean): void;
  /** Upload a file into the project and refresh the tree. */
  upload(path: string, blob: Blob): Promise<void>;
}

/** Marks where the cursor should land in a block passed to insertBlock. */
const CURSOR = "\u0001";
const MAX_UPLOAD = 25 * 1024 * 1024;

// ---------- helpers ----------

const ESC: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "&": "\\&",
  "%": "\\%",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "{": "\\{",
  "}": "\\}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};
/** Escape text so LaTeX shows it literally. */
export const escTex = (s: string): string => s.replace(/[\\&%$#_{}~^]/g, (c) => ESC[c]);

/** A file name that is safe for LaTeX and for the server's path rules. */
export function sanitizeName(name: string): string {
  let n = name.trim().replace(/\s+/g, "_").replace(/[^A-Za-z0-9._-]/g, "_").replace(/_+/g, "_");
  n = n.slice(-80).replace(/^[-.]+/, "").replace(/\.+$/, "");
  return n || "file";
}

/** `dir + name`, or `dir + name-1.ext`, `-2` ... if that path is taken (lower-case set). */
export function uniquePath(dir: string, name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let p = dir + name;
  let n = 1;
  while (taken.has(p.toLowerCase())) p = `${dir}${stem}-${n++}${ext}`;
  return p;
}

/** Wrap the selection (or insert an empty pair). Wrapping again unwraps. */
export function wrapSelection(view: EditorView, before: string, after: string): void {
  const { state } = view;
  const spec = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    if (
      text.length >= before.length + after.length &&
      text.startsWith(before) &&
      text.endsWith(after)
    ) {
      const inner = text.slice(before.length, text.length - after.length);
      return {
        changes: { from: range.from, to: range.to, insert: inner },
        range: EditorSelection.range(range.from, range.from + inner.length),
      };
    }
    return {
      changes: [
        { from: range.from, insert: before },
        { from: range.to, insert: after },
      ],
      range: range.empty
        ? EditorSelection.cursor(range.from + before.length)
        : EditorSelection.range(range.from + before.length, range.to + before.length),
    };
  });
  view.dispatch(state.update(spec, { scrollIntoView: true, userEvent: "input" }));
  view.focus();
}

/** Insert a block at the cursor, starting on a fresh line if the line already has text. */
function insertBlock(view: EditorView, text: string): void {
  const { state } = view;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.from);
  const prefix = state.sliceDoc(line.from, sel.from).trim() ? "\n" : "";
  const full = prefix + text;
  const cur = full.indexOf(CURSOR);
  const clean = full.replace(CURSOR, "");
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: clean },
    selection: { anchor: sel.from + (cur >= 0 ? cur : clean.length) },
    scrollIntoView: true,
    userEvent: "input",
  });
  view.focus();
}

/** A bulleted or numbered list. A multi-line selection becomes the items. */
export function insertList(view: EditorView, env: "itemize" | "enumerate"): void {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) {
    const first = state.doc.lineAt(sel.from);
    const last = state.doc.lineAt(sel.to);
    const indent = /^\s*/.exec(first.text)![0];
    const items: string[] = [];
    for (let n = first.number; n <= last.number; n++) {
      const t = state.doc.line(n).text.trim();
      if (t) items.push(`${indent}  \\item ${t}`);
    }
    const text = `${indent}\\begin{${env}}\n${items.join("\n")}\n${indent}\\end{${env}}`;
    view.dispatch({
      changes: { from: first.from, to: last.to, insert: text },
      selection: { anchor: first.from + text.length },
      userEvent: "input",
    });
  } else {
    const line = state.doc.lineAt(sel.head);
    const indent = /^\s*/.exec(line.text)![0];
    const head = `\\begin{${env}}\n${indent}  \\item `;
    const text = `${head}\n${indent}\\end{${env}}`;
    view.dispatch({
      changes: { from: sel.head, insert: text },
      selection: { anchor: sel.head + head.length },
      scrollIntoView: true,
      userEvent: "input",
    });
  }
  view.focus();
}

function insertTable(view: EditorView, rows: number, cols: number): void {
  const spec = "|" + "c|".repeat(cols);
  const row = "    " + Array(cols).fill(" ").join("&") + " \\\\";
  const lines = ["\\begin{table}[htbp]", "  \\centering", `  \\begin{tabular}{${spec}}`, "    \\hline"];
  for (let r = 0; r < rows; r++) {
    lines.push(r === 0 ? row.replace("    ", "    " + CURSOR) : row, "    \\hline");
  }
  lines.push("  \\end{tabular}", "  \\caption{}", "  \\label{tab:}", "\\end{table}");
  insertBlock(view, lines.join("\n"));
}

/** Rough check for "the cursor is inside math". */
function inMath(state: EditorState, pos: number): boolean {
  const text = state.sliceDoc(0, pos).replace(/(^|[^\\])%.*$/gm, "$1");
  if (((text.match(/(?<!\\)\$/g) ?? []).length & 1) === 1) return true;
  const MATH = "equation\\*?|align\\*?|gather\\*?|multline\\*?|displaymath|math|eqnarray\\*?|flalign\\*?";
  const re = new RegExp(`\\\\begin\\{(?:${MATH})\\}|\\\\end\\{(?:${MATH})\\}|\\\\\\[|\\\\\\]|\\\\\\(|\\\\\\)`, "g");
  let open = 0;
  for (const m of text.matchAll(re)) {
    const t = m[0];
    if (t.startsWith("\\begin") || t === "\\[" || t === "\\(") open++;
    else open = Math.max(0, open - 1);
  }
  return open > 0;
}

function insertMathSymbol(view: EditorView, cmd: string): void {
  const { state } = view;
  const sel = state.selection.main;
  const next = state.sliceDoc(sel.to, sel.to + 1);
  const text = inMath(state, sel.from) ? cmd + (/[A-Za-z]/.test(next) ? " " : "") : `$${cmd}$`;
  view.dispatch(state.update(state.replaceSelection(text), { scrollIntoView: true, userEvent: "input" }));
  view.focus();
}

function insertText(view: EditorView, text: string): void {
  view.dispatch(
    view.state.update(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input" }),
  );
  view.focus();
}

// ---------- small form helpers ----------

function field(label: string, control: HTMLElement): HTMLElement {
  const row = el("label", "dlg-field");
  row.append(el("span", undefined, label), control);
  return row;
}

function textInput(placeholder = "", value = ""): HTMLInputElement {
  const i = el("input");
  i.type = "text";
  i.placeholder = placeholder;
  i.value = value;
  i.spellcheck = false;
  return i;
}

function actions(...buttons: HTMLElement[]): HTMLElement {
  const row = el("div", "dlg-actions");
  row.append(...buttons);
  return row;
}

function button(text: string, cls = ""): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

// ---------- symbols ----------

const MATH_SYMBOLS: [string, string][] = [
  ["α", "\\alpha"], ["β", "\\beta"], ["γ", "\\gamma"], ["δ", "\\delta"], ["ε", "\\varepsilon"],
  ["θ", "\\theta"], ["λ", "\\lambda"], ["μ", "\\mu"], ["π", "\\pi"], ["ρ", "\\rho"],
  ["σ", "\\sigma"], ["τ", "\\tau"], ["φ", "\\varphi"], ["ω", "\\omega"], ["Γ", "\\Gamma"],
  ["Δ", "\\Delta"], ["Θ", "\\Theta"], ["Λ", "\\Lambda"], ["Σ", "\\Sigma"], ["Φ", "\\Phi"],
  ["Ω", "\\Omega"], ["±", "\\pm"], ["×", "\\times"], ["÷", "\\div"], ["·", "\\cdot"],
  ["≤", "\\leq"], ["≥", "\\geq"], ["≠", "\\neq"], ["≈", "\\approx"], ["≡", "\\equiv"],
  ["∝", "\\propto"], ["∞", "\\infty"], ["∂", "\\partial"], ["∇", "\\nabla"], ["∑", "\\sum"],
  ["∏", "\\prod"], ["∫", "\\int"], ["→", "\\rightarrow"], ["⇒", "\\Rightarrow"],
  ["↔", "\\leftrightarrow"], ["∈", "\\in"], ["∉", "\\notin"], ["⊂", "\\subset"],
  ["⊆", "\\subseteq"], ["∪", "\\cup"], ["∩", "\\cap"], ["∀", "\\forall"], ["∃", "\\exists"],
  ["∅", "\\emptyset"], ["…", "\\ldots"],
];

const TEXT_SYMBOLS: [string, string][] = [
  ["§", "\\S{}"], ["¶", "\\P{}"], ["©", "\\copyright{}"], ["®", "\\textregistered{}"],
  ["™", "\\texttrademark{}"], ["†", "\\dag{}"], ["‡", "\\ddag{}"], ["°", "\\textdegree{}"],
  ["€", "\\texteuro{}"], ["£", "\\pounds{}"], ["•", "\\textbullet{}"], ["–", "--"], ["—", "---"],
  ["“”", "``''"],
];

function symbolPopup(anchor: HTMLElement, ctx: InsertCtx): void {
  showPopup(anchor, (box, close) => {
    const section = (title: string, list: [string, string][], insert: (cmd: string) => void) => {
      box.append(el("div", "popup-title", title));
      const grid = el("div", "sym-grid");
      for (const [glyph, cmd] of list) {
        const b = button(glyph, "sym");
        b.title = cmd;
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", () => {
          close();
          insert(cmd);
        });
        grid.append(b);
      }
      box.append(grid);
    };
    section("Math (wrapped in $ $ when outside math)", MATH_SYMBOLS, (c) => insertMathSymbol(ctx.view, c));
    section("Text", TEXT_SYMBOLS, (c) => insertText(ctx.view, c));
  });
}

// ---------- table and list popups ----------

function tablePopup(anchor: HTMLElement, ctx: InsertCtx): void {
  showPopup(anchor, (box, close) => {
    const label = el("div", "popup-title", "Insert table");
    const grid = el("div", "table-grid");
    const cells: HTMLElement[] = [];
    for (let r = 1; r <= 8; r++) {
      for (let c = 1; c <= 8; c++) {
        const cell = el("div", "tcell");
        cell.dataset.r = String(r);
        cell.dataset.c = String(c);
        grid.append(cell);
        cells.push(cell);
      }
    }
    const paint = (rr: number, cc: number) => {
      cells.forEach((cell) =>
        cell.classList.toggle("on", Number(cell.dataset.r) <= rr && Number(cell.dataset.c) <= cc),
      );
      label.textContent = rr && cc ? `${rr} rows × ${cc} columns` : "Insert table";
    };
    const pick = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>(".tcell");
    grid.addEventListener("mouseover", (e) => {
      const t = pick(e);
      if (t) paint(Number(t.dataset.r), Number(t.dataset.c));
    });
    grid.addEventListener("mouseleave", () => paint(0, 0));
    grid.addEventListener("click", (e) => {
      const t = pick(e);
      if (!t) return;
      close();
      insertTable(ctx.view, Number(t.dataset.r), Number(t.dataset.c));
      ctx.setStatus("Table inserted. It needs no extra packages.");
    });
    box.append(label, grid);
  });
}

function listPopup(anchor: HTMLElement, ctx: InsertCtx): void {
  showPopup(anchor, (box, close) => {
    popupItems(box, close, [
      ["Bulleted list", () => insertList(ctx.view, "itemize")],
      ["Numbered list", () => insertList(ctx.view, "enumerate")],
    ]);
  });
}

// ---------- link ----------

function linkDialog(ctx: InsertCtx): void {
  const { view } = ctx;
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to);
  showDialog(
    "Insert link",
    (body, close) => {
      const url = textInput("https://example.com", "https://");
      const text = textInput("Text to show (optional)", selected);
      const ok = button("Insert", "primary");
      const cancel = button("Cancel");
      const go = () => {
        const u = url.value.trim().replace(/[%#]/g, (c) => "\\" + c);
        if (!u || u === "https://") {
          url.focus();
          return;
        }
        const t = text.value.trim();
        close();
        insertText(view, t ? `\\href{${u}}{${escTex(t)}}` : `\\url{${u}}`);
        if (!view.state.doc.toString().includes("hyperref")) {
          ctx.setStatus("Link inserted. Add \\usepackage{hyperref} to the preamble.");
        }
      };
      for (const i of [url, text]) {
        i.addEventListener("keydown", (e) => {
          if (e.key === "Enter") go();
        });
      }
      ok.addEventListener("click", go);
      cancel.addEventListener("click", close);
      body.append(field("URL", url), field("Text to show", text), actions(cancel, ok));
    },
    { width: 440, onClose: () => view.focus() },
  );
}

// ---------- citation ----------

function citeDialog(ctx: InsertCtx): void {
  const { view } = ctx;
  showDialog(
    "Insert citation",
    (body, close) => {
      const keys = [...new Set(ctx.index().cites)].sort((a, b) => a.localeCompare(b));
      const filter = textInput("Filter keys…");
      const list = el("div", "dlg-list");
      const rows = new Map<string, HTMLElement>();
      const boxes = new Map<string, HTMLInputElement>();
      for (const k of keys) {
        const row = el("label", "dlg-check");
        const cb = el("input");
        cb.type = "checkbox";
        row.append(cb, document.createTextNode(" " + k));
        list.append(row);
        rows.set(k, row);
        boxes.set(k, cb);
      }
      if (keys.length === 0) {
        list.append(
          el(
            "p",
            "dlg-hint",
            "No citation keys found yet. Add a .bib file (and \\bibliography or \\addbibresource), " +
              "or type keys below.",
          ),
        );
      }
      filter.addEventListener("input", () => {
        const f = filter.value.trim().toLowerCase();
        for (const [k, row] of rows) row.hidden = !!f && !k.toLowerCase().includes(f);
      });

      const manual = textInput("key1, key2");
      const cmd = el("select");
      for (const c of ["cite", "citep", "citet", "parencite", "textcite", "autocite"]) {
        cmd.append(new Option("\\" + c, c));
      }
      const note = el("div", "dlg-note");
      const ok = button("Insert", "primary");
      const cancel = button("Cancel");
      ok.addEventListener("click", () => {
        const chosen = [...boxes].filter(([, cb]) => cb.checked).map(([k]) => k);
        const typed = manual.value.split(",").map((s) => s.trim()).filter(Boolean);
        const all = [...new Set([...chosen, ...typed])];
        if (all.length === 0) {
          note.textContent = "Pick at least one key.";
          note.classList.add("bad");
          return;
        }
        close();
        insertText(view, `\\${cmd.value}{${all.join(",")}}`);
      });
      cancel.addEventListener("click", close);
      body.append(
        filter,
        list,
        field("Or type keys", manual),
        field("Command", cmd),
        note,
        actions(cancel, ok),
      );
    },
    { width: 460, onClose: () => view.focus() },
  );
}

// ---------- figure ----------

const FIG_EXT = /\.(png|jpe?g|pdf|eps)$/i;
const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "application/pdf": "pdf",
};

function figureDialog(ctx: InsertCtx): void {
  const { view } = ctx;
  showDialog(
    "Insert figure",
    (body, close) => {
      let chosen: string | null = null;
      const note = el("div", "dlg-note");
      const ok = button("Insert", "primary");
      ok.disabled = true;
      const cancel = button("Cancel");

      const width = el("select");
      for (const [label, v] of [["Full width", "1"], ["80% of the width", "0.8"], ["50% of the width", "0.5"], ["30% of the width", "0.3"]]) {
        width.append(new Option(label, v));
      }
      width.value = "0.8";
      const caption = textInput("Caption");
      const label = textInput("Label, e.g. results (optional)");

      const fail = (msg: string) => {
        chosen = null;
        ok.disabled = true;
        note.textContent = msg;
        note.classList.add("bad");
      };
      const choose = (path: string, msg: string) => {
        chosen = path;
        ok.disabled = false;
        note.textContent = msg;
        note.classList.remove("bad");
      };

      async function uploadAs(blob: Blob, name: string) {
        if (!FIG_EXT.test(name)) return fail("Use a PNG, JPG, PDF or EPS file (pdfLaTeX can't use other formats).");
        if (blob.size > MAX_UPLOAD) return fail("That file is larger than 25 MB.");
        const taken = new Set(ctx.entries().map((e) => e.path.toLowerCase()));
        const path = uniquePath("figures/", sanitizeName(name), taken);
        note.classList.remove("bad");
        note.textContent = "Uploading…";
        try {
          await ctx.upload(path, blob);
          choose(path, `Uploaded as ${path}`);
        } catch (e) {
          fail(e instanceof Error ? e.message : String(e));
        }
      }

      const tabs = el("div", "dlg-tabs");
      const pane = el("div", "dlg-pane");

      const buildUpload = (p: HTMLElement) => {
        const input = el("input");
        input.type = "file";
        input.accept = ".png,.jpg,.jpeg,.pdf,.eps";
        input.addEventListener("change", () => {
          const f = input.files?.[0];
          if (f) void uploadAs(f, f.name);
        });
        p.append(input, el("p", "dlg-hint", "PNG, JPG, PDF or EPS. It is added to the figures folder."));
      };

      const buildProject = (p: HTMLElement) => {
        const images = ctx.index().images.filter((x) => FIG_EXT.test(x));
        if (images.length === 0) {
          p.append(el("p", "dlg-hint", "No images in this project yet. Upload one first."));
          return;
        }
        const sel = el("select");
        sel.size = Math.min(8, images.length);
        for (const img of images) sel.append(new Option(img, img));
        sel.addEventListener("change", () => choose(sel.value, `Using ${sel.value}`));
        p.append(sel);
      };

      const buildOther = (p: HTMLElement) => {
        p.append(
          el(
            "p",
            "dlg-hint",
            "This editor holds a single project, so there are no other projects to pick from yet.",
          ),
        );
      };

      const buildUrl = (p: HTMLElement) => {
        const url = textInput("https://example.com/image.png");
        const go = button("Fetch");
        const run = async () => {
          const u = url.value.trim();
          if (!/^https?:\/\//i.test(u)) return fail("Enter a full http(s) address.");
          note.classList.remove("bad");
          note.textContent = "Downloading…";
          try {
            const r = await fetch(u);
            if (!r.ok) throw new Error(`The server answered ${r.status}.`);
            const blob = await r.blob();
            let name = decodeURIComponent(new URL(u).pathname.split("/").pop() || "image");
            if (!FIG_EXT.test(name)) {
              const ext = MIME_EXT[blob.type.split(";")[0]];
              if (!ext) return fail("That file isn't a PNG, JPG or PDF.");
              name = name.replace(/\.[^.]*$/, "") + "." + ext;
            }
            await uploadAs(blob, name);
          } catch (e) {
            fail(
              e instanceof TypeError
                ? "That site doesn't allow downloads from the browser. Save the image and upload it instead."
                : e instanceof Error
                  ? e.message
                  : String(e),
            );
          }
        };
        go.addEventListener("click", () => void run());
        url.addEventListener("keydown", (e) => {
          if (e.key === "Enter") void run();
        });
        p.append(field("Image address", url), go);
      };

      const defs: [string, (p: HTMLElement) => void][] = [
        ["Upload from computer", buildUpload],
        ["From project files", buildProject],
        ["From another project", buildOther],
        ["From URL", buildUrl],
      ];
      const select = (i: number) => {
        [...tabs.children].forEach((c, j) => c.classList.toggle("active", i === j));
        pane.replaceChildren();
        defs[i][1](pane);
      };
      defs.forEach(([name], i) => {
        const b = button(name, "dlg-tab");
        b.addEventListener("click", () => select(i));
        tabs.append(b);
      });

      ok.addEventListener("click", () => {
        if (!chosen) return;
        const stem = chosen.slice(chosen.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
        const lab = (label.value.trim() || stem).replace(/[^A-Za-z0-9:_.-]/g, "-");
        const cap = escTex(caption.value.trim());
        const text = [
          "\\begin{figure}[htbp]",
          "  \\centering",
          `  \\includegraphics[width=${width.value}\\linewidth]{${chosen}}`,
          `  \\caption{${cap}${cap ? "" : CURSOR}}`,
          `  \\label{fig:${lab}}`,
          "\\end{figure}",
        ].join("\n");
        close();
        insertBlock(view, text);
        ctx.setStatus(
          view.state.doc.toString().includes("graphicx")
            ? "Figure inserted."
            : "Figure inserted. Add \\usepackage{graphicx} to the preamble.",
        );
      });
      cancel.addEventListener("click", close);

      body.append(
        tabs,
        pane,
        note,
        field("Size", width),
        field("Caption", caption),
        field("Label", label),
        actions(cancel, ok),
      );
      select(0);
    },
    { width: 560, onClose: () => view.focus() },
  );
}

// ---------- toolbar ----------

export function initInsertToolbar(host: HTMLElement, ctx: InsertCtx): void {
  const tool = (html: string, title: string, cls: string, run: (btn: HTMLButtonElement) => void) => {
    const b = button("", `tool ${cls}`.trim());
    b.title = title;
    b.innerHTML = html;
    // Keep the editor's selection and focus when the button is pressed.
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      if (ctx.ready()) run(b);
    });
    host.append(b);
    return b;
  };
  const sep = () => host.append(el("span", "tsep"));

  tool("B", "Bold (Ctrl+B)", "bold", () => wrapSelection(ctx.view, "\\textbf{", "}"));
  tool("I", "Italic (Ctrl+I)", "italic", () => wrapSelection(ctx.view, "\\textit{", "}"));
  sep();
  tool("Ω", "Symbol", "", (b) => symbolPopup(b, ctx));
  tool(icon("link"), "Link", "", () => linkDialog(ctx));
  tool(icon("cite"), "Citation", "", () => citeDialog(ctx));
  sep();
  tool(icon("image"), "Figure", "", () => figureDialog(ctx));
  tool(icon("table"), "Table", "", (b) => tablePopup(b, ctx));
  tool(icon("list"), "List", "", (b) => listPopup(b, ctx));
}

// Used by main.ts to keep the citation index in step with the open document.
export { scanCites };
