import {
  acceptCompletion,
  clearSnippet,
  hasNextSnippetField,
  hasPrevSnippetField,
} from "@codemirror/autocomplete";
import { indentLess, indentMore, indentWithTab, redo, selectAll, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { EditorSelection, EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import type { Diagnostic } from "@codemirror/lint";
import { basicSetup } from "codemirror";
import * as api from "./api";
import type { Entry, SearchHit } from "./api";
import { parseLog } from "./errors";
import type { Problem, Severity } from "./errors";
import { initHistory } from "./history";
import { ic } from "./icons";
import { initInsertToolbar, insertList, sanitizeName, wrapSelection } from "./insert";
import { emptyIndex, latex, scanCites, scanLabels } from "./latex";
import type { ProjectIndex } from "./latex";
import { getMode, initLayout, setMode, sideVisible, toggleSide } from "./layout";
import { buildMenus } from "./menubar";
import type { MenuDef } from "./menubar";
import { navigate, setJump } from "./nav";
import { offerPackages } from "./packages";
import { clearPdf, getZoom, rerender, setZoom, showPdf, zoomBy } from "./pdf";
import { onPrefs, prefs } from "./prefs";
import { initTree } from "./tree";
import { applyIcons, el, showDialog } from "./ui";
import "./finish.css";
import "./mobile";
import { openViewer } from "./viewer-link";

// ---------- DOM ----------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const treeEl = $("tree");
const treeHead = $("tree-head");
const railFiles = $("rail-files");
const railSearch = $("rail-search");
const searchPanel = $("search-panel");
const searchInput = $<HTMLInputElement>("search-input");
const searchResults = $("search-results");
const editorEl = $("editor");
const toolbarEl = $("editor-toolbar");
const emptyEl = $("empty");
const filenameEl = $("filename");
const statusEl = $("status");
const previewEl = $("preview");
const compileBtn = $<HTMLButtonElement>("compile");
const downloadBtn = $<HTMLButtonElement>("download");
const fileInput = $<HTMLInputElement>("file-input");
const panelEl = $("problems");
const summaryEl = $("problems-summary");
const listEl = $("problems-list");
const logEl = $("log");
const boxesBtn = $<HTMLButtonElement>("toggle-boxes");
const rawBtn = $<HTMLButtonElement>("toggle-raw");
const imageEl = $("image-view");
applyIcons();
railFiles.innerHTML = ic("files", 20);
railSearch.innerHTML = ic("search", 20);

/** Fallback document when the open file isn't one itself. */
const MAIN_FILE = "main.tex";

/** Saving one of these recompiles (when "Compile on save" is on). */
const COMPILE_TRIGGERS = /\.(tex|bib|sty|cls|clo|bst|bbx|cbx|lbx|def|cfg|tikz|ltx)$/i;

const MAX_UPLOAD = 25 * 1024 * 1024;
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

// ---------- state ----------

let projectId: string | null = null;
let projectName = "";

let entries: Entry[] = [];
let current: string | null = null;
/** Editor state (text, undo history, cursor) for open files we've switched away from. */
const states = new Map<string, EditorState>();
/** Files with unsaved changes. */
const dirty = new Set<string>();
let compiling = false;
let pendingCompile = false;

/** Which document the preview shows, and the PDF behind it (for Download). */
let previewRoot: string | null = null;
let shownPdf: string | null = null;
/** The last document we compiled or previewed. Chapter files compile this. */
let lastRoot: string | null = null;

/** Results of the latest compile. */
let problems: Problem[] = [];
let rawLog = "";
let showBoxes = false;
let showRaw = false;

/** Labels, citation keys and file names for autocomplete. */
let index: ProjectIndex = emptyIndex();
const getIndex = () => index;

/** Which panel the sidebar shows. */
let sideTab: "files" | "search" = "files";

/** Folder the next upload goes into. */
let uploadDir = "";

/** An image shown in place of the editor, or null. */
let imagePath: string | null = null;

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

function setStatus(msg: string, isError = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle("error", isError);
}

const fail = (e: unknown) => setStatus(e instanceof Error ? e.message : String(e), true);

const within = (p: string, base: string) => p === base || p.startsWith(base + "/");

const isTex = (p: string | null): p is string => p !== null && /\.tex$/i.test(p);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---------- the file tree (see tree.ts) ----------

const tree = initTree({
  entries: () => entries,
  current: () => current ?? imagePath,
  projectName: () => projectName,
  hidden: (path, all) => isGenerated(path, all),
  open: (path) => void openFile(path),
  create: async (kind, path) => {
    if (kind === "dir") await api.mkdir(path);
    else await api.writeFile(path, "");
  },
  refresh: refreshTree,
  rename: renameTo,
  duplicate: duplicatePath,
  remove: removePath,
  upload: pickUpload,
  uploadFiles: (files, dir) => void uploadFiles(files, dir),
  isDirty: (path) => dirty.has(path),
  showTree,
  closeSidebar: () => {
    if (sideVisible()) toggleSide();
    renderRail();
  },
  status: setStatus,
});

const renderTree = () => tree.render();

// ---------- editor ----------

/**
 * While a snippet such as \begin{...} ... \end{...} is active, both copies of the name are
 * edited together. Any arrow key ends that: drop the mirrored cursor and let the key move
 * the one that is left.
 */
function leaveSnippet(v: EditorView): boolean {
  const st = v.state;
  if (st.selection.ranges.length > 1 && (hasNextSnippetField(st) || hasPrevSnippetField(st))) {
    clearSnippet(v);
    const first = v.state.selection.ranges[0];
    v.dispatch({ selection: EditorSelection.single(first.anchor, first.head) });
  }
  return false; // not handled: the arrow key still does its normal job
}

function makeState(doc: string, path: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      Prec.high(
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              void save();
              return true;
            },
          },
          {
            key: "Mod-Shift-s",
            preventDefault: true,
            run: () => {
              void save();
              return true;
            },
          },
          {
            key: "Mod-Enter",
            preventDefault: true,
            run: () => {
              void compileProject();
              return true;
            },
          },
          {
            key: "Mod-b",
            preventDefault: true,
            run: () => {
              if (!isTex(path)) return false;
              wrapSelection(view, "\\textbf{", "}");
              return true;
            },
          },
          {
            key: "Mod-i",
            preventDefault: true,
            run: () => {
              if (!isTex(path)) return false;
              wrapSelection(view, "\\textit{", "}");
              return true;
            },
          },
          { key: "ArrowLeft", run: leaveSnippet },
          { key: "ArrowRight", run: leaveSnippet },
          { key: "ArrowUp", run: leaveSnippet },
          { key: "ArrowDown", run: leaveSnippet },
          // Tab accepts a suggestion; otherwise it indents (and never leaves the editor).
          // Inside a snippet, Tab jumps to the next field before reaching this.
          { key: "Tab", run: acceptCompletion },
          indentWithTab,
        ]),
      ),
      basicSetup,
      lintGutter(),
      latex(getIndex),
      EditorView.contentAttributes.of((): Record<string, string> =>
        prefs.spellcheck
          ? { spellcheck: "true", lang: prefs.language, autocorrect: "off", autocapitalize: "off" }
          : { spellcheck: "false" },
      ),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !dirty.has(path)) {
          dirty.add(path);
          renderTree();
          renderHeader();
        }
      }),
    ],
  });
}

const view = new EditorView({
  parent: editorEl,
  state: EditorState.create({ doc: "", extensions: [basicSetup] }),
});

// Font and spelling changes from Settings.
onPrefs(() => {
  view.dispatch({});
  view.requestMeasure();
});

function renderHeader() {
  const base = projectName || "No project open";
  const shown = current ?? imagePath;
  filenameEl.textContent = shown
    ? `${base} / ${shown}${current && dirty.has(current) ? " ●" : ""}`
    : base;
  editorEl.hidden = current === null;
  emptyEl.hidden = current !== null || imagePath !== null;
  imageEl.hidden = imagePath === null;
  toolbarEl.hidden = !isTex(current);
}

/** Show the latest compile's errors and warnings as markers in the open file. */
function applyDiagnostics() {
  if (!current) return;
  const doc = view.state.doc;
  const diags: Diagnostic[] = [];
  for (const p of problems) {
    if (p.file !== current || p.line === null || p.severity === "box") continue;
    const line = doc.line(Math.min(Math.max(p.line, 1), doc.lines));
    diags.push({ from: line.from, to: line.to, severity: p.severity, message: p.message });
  }
  view.dispatch(setDiagnostics(view.state, diags));
}

const IMAGE_VIEW = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;

const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

/** Show an image in place of the editor. */
function showImage(path: string) {
  if (current) states.set(current, view.state);
  current = null;
  imagePath = path;
  tree.reveal(path);

  const bytes = entries.find((e) => e.path === path)?.size ?? 0;
  const stage = el("div", "iv-stage");
  const img = document.createElement("img");
  img.alt = path;
  img.src = api.rawUrl(path);
  const cap = el("div", "iv-cap", path);
  img.addEventListener("load", () => {
    cap.textContent =
      `${path} · ${img.naturalWidth} × ${img.naturalHeight} px · ${fmtSize(bytes)} · click the image to switch between fit and actual size`;
  });
  img.addEventListener("error", () => {
    cap.textContent = `${path} · this image could not be displayed`;
  });
  img.addEventListener("click", () => stage.classList.toggle("actual"));
  stage.append(img);
  imageEl.replaceChildren(stage, cap);

  renderHeader();
  renderTree();
  setStatus("");
}

async function openFile(path: string) {
  if (IMAGE_VIEW.test(path)) {
    showImage(path);
    return;
  }
  if (path === current) {
    tree.reveal(path);
    renderTree();
    return;
  }
  try {
    let next = states.get(path);
    if (!next) next = makeState(await api.readFile(path), path);
    if (current) states.set(current, view.state);
    current = path;
    imagePath = null;
    tree.reveal(path);
    view.setState(next);
    applyDiagnostics();
    renderHeader();
    renderTree();
    view.focus();
    setStatus("");
    void syncPreview();
  } catch (e) {
    fail(e);
  }
}
/** Open `file` and put the cursor at the start of `line`. */
async function jumpTo(file: string, line: number) {
  await openFile(file);
  if (current !== file) return;
  const doc = view.state.doc;
  const pos = doc.line(Math.min(Math.max(line, 1), doc.lines)).from;
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}

function closeCurrent() {
  current = null;
  imagePath = null;
  view.setState(EditorState.create({ doc: "", extensions: [basicSetup] }));
  renderHeader();
}

/** Current text of an open file, whether it's showing or parked in `states`. */
function textOf(path: string): string | null {
  if (path === current) return view.state.doc.toString();
  return states.get(path)?.doc.toString() ?? null;
}

async function saveFile(path: string) {
  const text = textOf(path);
  if (text === null) return;
  await api.writeFile(path, text);
  dirty.delete(path);
}

/** Save the open file, then recompile if "Compile on save" is on. */
async function save() {
  if (!current) return;
  const path = current;
  try {
    await saveFile(path);
    renderTree();
    renderHeader();
    setStatus(`Saved ${path}`);
  } catch (e) {
    fail(e);
    return;
  }
  void refreshIndex();
  if (prefs.compileOnSave && COMPILE_TRIGGERS.test(path)) void compileProject();
}

async function saveAll() {
  try {
    for (const p of [...dirty]) await saveFile(p);
  } finally {
    renderTree();
    renderHeader();
  }
}

// ---------- autocomplete index ----------

const IMAGE_EXT = /\.(png|jpe?g|pdf|svg|eps|gif)$/i;

/** Rebuild labels, citation keys and file lists. Open files use their live text. */
let indexing = false;
let indexAgain = false;
async function refreshIndex() {
  if (!projectId) return;
  if (indexing) {
    indexAgain = true;
    return;
  }
  indexing = true;
  const forProject = projectId;
  try {
    do {
      indexAgain = false;
      const files = entries.filter((e) => e.kind === "file");
      const all = new Set(files.map((e) => e.path));
      const labels = new Set<string>();
      const cites = new Set<string>();

      const sources = files
        .filter((e) => e.text && /\.(tex|bib)$/i.test(e.path) && e.size < 500_000)
        .slice(0, 100);
      await Promise.all(
        sources.map(async (e) => {
          const text = textOf(e.path) ?? (await api.readFile(e.path).catch(() => ""));
          const isBib = /\.bib$/i.test(e.path);
          if (!isBib) scanLabels(text).forEach((l) => labels.add(l));
          scanCites(text, isBib).forEach((c) => cites.add(c));
        }),
      );

      if (projectId !== forProject) return; // switched project meanwhile
      index = {
        labels: [...labels],
        cites: [...cites],
        texFiles: files.filter((e) => /\.tex$/i.test(e.path)).map((e) => e.path),
        bibFiles: files.filter((e) => /\.bib$/i.test(e.path)).map((e) => e.path),
        images: files
          .filter((e) => IMAGE_EXT.test(e.path) && !isGenerated(e.path, all))
          .map((e) => e.path),
      };
    } while (indexAgain);
  } catch {
    /* autocomplete just keeps the previous index */
  } finally {
    indexing = false;
  }
}

// ---------- which document to compile and preview ----------

const hasFile = (p: string) => entries.some((e) => e.kind === "file" && e.path === p);

const pdfOf = (root: string) => root.replace(/\.tex$/i, "") + ".pdf";

/** Resolve `.` and `..`; null if the path escapes the project. */
function normalize(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join("/");
}

type RootResult = { root: string } | { error: string };

/**
 * The document to build when `path` is open:
 *  1. a `% !TEX root = file.tex` comment names it,
 *  2. a top-level file with \documentclass is its own document,
 *  3. otherwise (chapters, .bib, .sty ...) the last document, or main.tex.
 */
function rootFor(path: string | null): RootResult {
  if (path && /\.tex$/i.test(path)) {
    const text = textOf(path) ?? "";

    const magic = /^[ \t]*%\s*!TEX\s+root\s*=\s*(.+?)\s*$/im.exec(text);
    if (magic) {
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
      for (const c of [normalize(dir + magic[1]), normalize(magic[1])]) {
        if (c && hasFile(c)) return { root: c };
      }
      return { error: `Root file "${magic[1]}" (from the % !TEX root comment) was not found.` };
    }

    if (/^[^%\n]*\\documentclass/m.test(text)) {
      if (path.includes("/")) {
        return {
          error:
            "Documents inside subfolders can't be compiled on their own yet. " +
            "Move it to the top level, or add a % !TEX root = ... comment.",
        };
      }
      return { root: path };
    }
  }
  if (lastRoot && hasFile(lastRoot)) return { root: lastRoot };
  if (hasFile(MAIN_FILE)) return { root: MAIN_FILE };
  return { error: "No document to compile. Add \\documentclass to this file, or create main.tex." };
}

/** Show the previous build of the document that belongs to the open file. */
async function syncPreview() {
  if (!current) return;
  const found = rootFor(current);
  if ("error" in found) return;
  const root = found.root;
  lastRoot = root;
  if (root === previewRoot) return;

  previewRoot = root;
  shownPdf = null;
  downloadBtn.disabled = true;
  problems = [];
  panelEl.hidden = true;
  applyDiagnostics();

  const pdf = pdfOf(root);
  try {
    await showPdf(previewEl, api.pdfUrl(pdf));
    if (previewRoot === root) {
      shownPdf = pdf;
      downloadBtn.disabled = false;
    }
  } catch {
    // No earlier build. Don't clobber a newer switch.
    if (previewRoot === root) clearPreview(root, `Press Compile to build ${root}.`);
  }
}

function clearPreview(root: string | null, message: string) {
  previewRoot = root;
  shownPdf = null;
  downloadBtn.disabled = true;
  clearPdf(previewEl, message);
}

function triggerDownload(href: string, name: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

function downloadPdf() {
  if (!shownPdf) return;
  triggerDownload(api.pdfUrl(shownPdf), shownPdf.slice(shownPdf.lastIndexOf("/") + 1));
}

function downloadSource() {
  if (!current) return;
  const text = textOf(current) ?? "";
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  triggerDownload(url, current.slice(current.lastIndexOf("/") + 1));
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function openPdfTab() {
  if (shownPdf) openViewer();
}

// ---------- word count ----------

function countWords(src: string): { words: number; chars: number } {
  let t = src.replace(/(^|[^\\])%.*$/gm, "$1");
  const b = t.indexOf("\\begin{document}");
  if (b >= 0) t = t.slice(b + "\\begin{document}".length);
  const e = t.indexOf("\\end{document}");
  if (e >= 0) t = t.slice(0, e);
  t = t
    .replace(/\\(?:begin|end)\{[^}]*\}/g, " ")
    .replace(
      /\\(?:label|ref|eqref|autoref|cref|pageref|cite[a-z]*|usepackage|documentclass|input|include|includegraphics|bibliography|bibliographystyle|addbibresource|url|vspace|hspace)\*?(?:\[[^\]]*\])*\{[^}]*\}/gi,
      " ",
    )
    .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g, " ")
    .replace(/\\[A-Za-z@]+\*?/g, " ")
    .replace(/\\./g, " ")
    .replace(/[{}[\]]/g, " ");
  const words = t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
  return { words: words.length, chars: words.join("").length };
}

function showWordCount() {
  if (!current) {
    setStatus("Open a file first.", true);
    return;
  }
  const name = current;
  const text = textOf(name) ?? "";
  const { words, chars } = countWords(text);
  showDialog(
    "Word count",
    (body) => {
      const table = el("table", "stats");
      const rows: [string, string][] = [
        ["File", name],
        ["Words", words.toLocaleString()],
        ["Characters (letters and digits)", chars.toLocaleString()],
        ["Lines", text.split("\n").length.toLocaleString()],
      ];
      for (const [k, v] of rows) {
        const tr = el("tr");
        tr.append(el("th", undefined, k), el("td", undefined, v));
        table.append(tr);
      }
      body.append(
        table,
        el("p", "dlg-hint", "Approximate: LaTeX commands, math and the preamble are not counted."),
      );
    },
    { width: 420, onClose: () => view.focus() },
  );
}

// ---------- problems panel ----------

const canOpen = (file: string) => entries.some((e) => e.path === file && e.text);

function renderProblems() {
  const count = (s: Severity) => problems.filter((p) => p.severity === s).length;
  const errors = count("error");
  const warnings = count("warning");
  const boxes = count("box");

  const parts: string[] = [];
  if (errors) parts.push(plural(errors, "error"));
  if (warnings) parts.push(plural(warnings, "warning"));
  summaryEl.textContent = parts.length ? parts.join(" · ") : "No errors or warnings";

  boxesBtn.hidden = boxes === 0;
  boxesBtn.textContent = `${showBoxes ? "Hide" : "Show"} ${plural(boxes, "box notice")}`;
  rawBtn.textContent = showRaw ? "Hide raw log" : "Raw log";

  listEl.replaceChildren();
  for (const p of problems) {
    if (p.severity === "box" && !showBoxes) continue;

    const row = document.createElement("div");
    row.className = `problem ${p.severity}`;

    const where = document.createElement("span");
    where.className = "where";
    where.textContent = p.label;
    where.title = p.label;

    const msg = document.createElement("span");
    msg.className = "msg";
    msg.textContent = p.message;

    row.append(where, msg);

    if (p.context) {
      const ctx = document.createElement("span");
      ctx.className = "ctx";
      ctx.textContent = p.context;
      row.append(ctx);
    }

    if (p.file !== null && p.line !== null && canOpen(p.file)) {
      const { file, line } = p;
      row.classList.add("jump");
      row.title = "Click to jump to this line";
      row.addEventListener("click", () => void jumpTo(file, line));
    }
    listEl.append(row);
  }

  logEl.textContent = rawLog;
  logEl.hidden = !showRaw;
}

function synthetic(message: string): Problem {
  return { severity: "error", file: null, line: null, label: "", message };
}

// ---------- compile ----------

async function compileProject() {
  if (!projectId) return;
  if (compiling) {
    pendingCompile = true; // run once more when this one finishes
    return;
  }
  const found = rootFor(current);
  if ("error" in found) {
    setStatus(found.error, true);
    return;
  }
  const root = found.root;
  const forProject = projectId;

  compiling = true;
  compileBtn.disabled = true;
  setStatus(`Compiling ${root}…`);
  try {
    await saveAll(); // the compiler reads from disk
    void refreshIndex();
    const r = await api.compile(root);
    if (projectId !== forProject) return; // the user opened another project meanwhile
    lastRoot = root;
    const secs = (r.duration_ms / 1000).toFixed(1);

    rawLog = r.output;
    showRaw = false;
    if (r.status === "timed_out") {
      problems = [synthetic("Compile timed out after 60 seconds. Check for an infinite loop.")];
    } else {
      problems = parseLog(r.tex_log ?? r.output, root);
      if (r.status === "failed" && !problems.some((p) => p.severity === "error")) {
        problems.unshift(
          synthetic("Compile failed, but no error line was found. See the raw log."),
        );
        showRaw = true;
      }
    }
    renderProblems();
    panelEl.hidden = problems.length === 0;
    applyDiagnostics();

    const errors = problems.filter((p) => p.severity === "error").length;
    const warnings = problems.filter((p) => p.severity === "warning").length;
    if (r.status === "success" && r.pdf) {
      await showPdf(previewEl, api.pdfUrl(r.pdf));
      previewRoot = root;
      shownPdf = r.pdf;
      downloadBtn.disabled = false;
      setStatus(
        `Compiled ${root} in ${secs}s` + (warnings ? ` · ${plural(warnings, "warning")}` : ""),
      );
    } else {
      // Keep the previous PDF, unless it belongs to a different document.
      if (previewRoot !== root) clearPreview(root, `${root} has not built successfully yet.`);
      setStatus(
        r.status === "timed_out"
          ? "Compile timed out"
          : `Compile failed: ${plural(Math.max(errors, 1), "error")}`,
        true,
      );
    }

    // A failed build may just be missing packages: offer to install all of them.
    if (r.status === "failed") {
      void offerPackages(r.tex_log ?? r.output, () => void compileProject(), setStatus);
    }
  } catch (e) {
    fail(e);
  } finally {
    compiling = false;
    compileBtn.disabled = false;
    if (pendingCompile) {
      pendingCompile = false;
      void compileProject();
    }
  }
}

// ---------- file tree data ----------

const GENERATED_SUFFIXES = [
  ".aux", ".log", ".fls", ".fdb_latexmk", ".out", ".toc", ".lof", ".lot", ".bbl", ".blg",
  ".bcf", ".run.xml", ".synctex.gz", ".nav", ".snm", ".vrb", ".xdv", ".idx", ".ind", ".ilg",
];

/** Hide LaTeX build output. A .pdf is hidden only if a .tex of the same name exists. */
function isGenerated(path: string, all: Set<string>): boolean {
  const p = path.toLowerCase();
  if (GENERATED_SUFFIXES.some((s) => p.endsWith(s))) return true;
  return p.endsWith(".pdf") && all.has(path.slice(0, -4) + ".tex");
}

async function refreshTree() {
  try {
    entries = await api.listFiles();
    renderTree();
    void refreshIndex();
  } catch (e) {
    fail(e);
  }
}

// ---------- sidebar: file tree and search ----------

function renderRail() {
  const visible = sideVisible();
  railFiles.classList.toggle("active", visible && sideTab === "files");
  railSearch.classList.toggle("active", visible && sideTab === "search");
  treeHead.hidden = sideTab !== "files";
  treeEl.hidden = sideTab !== "files";
  searchPanel.hidden = sideTab !== "search";
}

/** Make sure the sidebar is open on the file tree. */
function showTree() {
  sideTab = "files";
  if (!sideVisible()) toggleSide();
  renderRail();
}

/** Clicking the active icon hides the sidebar; clicking the other one switches to it. */
function pickTab(tab: "files" | "search") {
  if (sideVisible() && sideTab === tab) {
    toggleSide();
  } else {
    sideTab = tab;
    if (!sideVisible()) toggleSide();
  }
  renderRail();
  if (sideTab === "search" && sideVisible()) searchInput.focus();
}

let searchTimer: number | undefined;
let searchSeq = 0;

function note(text: string) {
  searchResults.replaceChildren(el("div", "sr-note", text));
}

function highlighted(text: string, q: string): HTMLElement {
  const span = el("span", "sr-text");
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) {
    span.textContent = text;
    return span;
  }
  span.append(
    document.createTextNode(text.slice(0, i)),
    el("mark", undefined, text.slice(i, i + q.length)),
    document.createTextNode(text.slice(i + q.length)),
  );
  return span;
}

function openHit(h: SearchHit) {
  if (h.project_id === projectId) {
    void jumpTo(h.path, h.line);
  } else {
    setJump({ file: h.path, line: h.line });
    navigate(`/project/${h.project_id}`);
  }
}

async function runSearch() {
  const q = searchInput.value.trim();
  const seq = ++searchSeq;
  if (q.length < 2) {
    note("Type at least 2 characters to search every project.");
    return;
  }
  note("Searching…");
  try {
    const hits = await api.searchAll(q);
    if (seq !== searchSeq) return;
    if (hits.length === 0) {
      note("No matches.");
      return;
    }
    searchResults.replaceChildren();
    let lastP = "";
    let lastF = "";
    for (const h of hits) {
      if (h.project_id !== lastP) {
        const here = h.project_id === projectId ? " (this project)" : "";
        searchResults.append(el("div", "sr-project", h.project_name + here));
        lastP = h.project_id;
        lastF = "";
      }
      if (h.path !== lastF) {
        searchResults.append(el("div", "sr-file", h.path));
        lastF = h.path;
      }
      const row = el("div", "sr-hit");
      row.append(el("span", "sr-line", String(h.line)), highlighted(h.text, q));
      row.addEventListener("click", () => openHit(h));
      searchResults.append(row);
    }
    if (hits.length >= 200) searchResults.append(el("div", "sr-note", "Showing the first 200 matches."));
  } catch (e) {
    if (seq === searchSeq) note(e instanceof Error ? e.message : String(e));
  }
}

// ---------- file operations ----------

function pickUpload(dir: string) {
  uploadDir = dir;
  fileInput.click();
}

async function uploadFiles(files: FileList, dir: string) {
  const list = [...files];
  let done = 0;
  try {
    for (const f of list) {
      if (f.size > MAX_UPLOAD) throw new Error(`${f.name} is larger than 25 MB.`);
      const name = sanitizeName(f.name);
      const path = dir ? `${dir}/${name}` : name;
      const exists = entries.some((e) => e.path === path);
      if (exists && !confirm(`${path} already exists. Replace it?`)) continue;
      await api.uploadFile(path, f, exists);
      if (exists) await reloadAfterRestore([path]);
      done++;
    }
    await refreshTree();
    setStatus(done ? `Uploaded ${plural(done, "file")}` : "Nothing uploaded");
  } catch (e) {
    await refreshTree();
    fail(e);
  }
}

function forget(path: string) {
  for (const k of [...states.keys()]) if (within(k, path)) states.delete(k);
  for (const k of [...dirty]) if (within(k, path)) dirty.delete(k);
}

/** Delete after asking. Returns false if the user cancelled. Errors go to the caller. */
async function removePath(path: string): Promise<boolean> {
  const folder = entries.some((e) => e.kind === "dir" && e.path === path);
  const what = folder ? `${path} and everything in it` : path;
  if (!confirm(`Delete ${what}? This cannot be undone.`)) return false;
  await api.deletePath(path);
  if (current && within(current, path)) closeCurrent();
  if (imagePath && within(imagePath, path)) {
    imagePath = null;
    renderHeader();
  }
  forget(path);
  await refreshTree();
  setStatus(`Deleted ${path}`);
  return true;
}

/** Rename or move. Unsaved edits are saved first, and an open file stays open. */
async function renameTo(from: string, to: string): Promise<void> {
  await saveAll();
  await api.rename(from, to);
  const reopen = current && within(current, from) ? to + current.slice(from.length) : null;
  const imgReopen = imagePath && within(imagePath, from) ? to + imagePath.slice(from.length) : null;
  if (imgReopen) imagePath = null;
  if (reopen) closeCurrent();
  forget(from);
  await refreshTree();
  if (reopen) await openFile(reopen);
  if (imgReopen) await openFile(imgReopen);
  setStatus(`Renamed to ${to}`);
}

/**
 * Copy a file or folder next to the original ("name-copy.ext"). Text files only: the server
 * has no binary read yet, so images and PDFs are skipped.
 */
async function duplicatePath(path: string): Promise<string | null> {
  const entry = entries.find((e) => e.path === path);
  if (!entry) return null;
  await saveAll();

  const taken = new Set(entries.map((e) => e.path.toLowerCase()));
  const dir = dirOf(path);
  const base = path.slice(dir ? dir.length + 1 : 0);
  const dot = entry.kind === "file" ? base.lastIndexOf(".") : -1;
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let n = 1;
  let target = "";
  do {
    target = `${dir ? dir + "/" : ""}${stem}-copy${n > 1 ? `-${n}` : ""}${ext}`;
    n++;
  } while (taken.has(target.toLowerCase()));

  const all = new Set(entries.map((e) => e.path));
  const items =
    entry.kind === "dir"
      ? entries.filter((e) => within(e.path, path) && !isGenerated(e.path, all))
      : [entry];

  let skipped = 0;
  for (const e of items) {
    const dest = target + e.path.slice(path.length);
    if (e.kind === "dir") {
      await api.mkdir(dest);
    } else if (e.text) {
      try {
        await api.writeFile(dest, await api.readFile(e.path));
      } catch {
        skipped++;
      }
    } else {
      skipped++;
    }
  }
  await refreshTree();
  setStatus(
    `Duplicated as ${target}` + (skipped ? ` (${plural(skipped, "binary file")} not copied)` : ""),
    skipped > 0,
  );
  return target;
}

/**
 * Files on disk were replaced (a history restore or an upload). Drop the cached editor
 * state for the affected files and reload them. `paths` = null means the whole project.
 */
async function reloadAfterRestore(paths: string[] | null) {
  const hit = (p: string) => paths === null || paths.some((q) => within(p, q));
  for (const k of [...states.keys()]) if (hit(k)) states.delete(k);
  for (const k of [...dirty]) if (hit(k)) dirty.delete(k);

  const reopen = current;
  await refreshTree();
  if (reopen && hit(reopen)) {
    current = null; // forces openFile to load from disk
    if (entries.some((e) => e.path === reopen && e.kind === "file")) {
      await openFile(reopen);
    } else {
      closeCurrent();
    }
  }
  renderHeader();
}

// ---------- menus ----------

const needFile = (fn: () => void) => () => {
  if (!current) {
    setStatus("Open a file first.", true);
    return;
  }
  fn();
};

const needTex = (fn: () => void) => () => {
  if (!isTex(current)) {
    setStatus("Open a .tex file first.", true);
    return;
  }
  fn();
};

const menus: MenuDef[] = [
  {
    label: "File",
    items: [
      { label: "New file", run: () => tree.startCreate("file") },
      { label: "New folder", run: () => tree.startCreate("dir") },
      { label: "Upload file", run: () => pickUpload(tree.focusDir()) },
      { label: "Rename", shortcut: "F2", run: needFile(() => tree.startRename(current as string)) },
      { label: "Word count", run: showWordCount },
      {
        label: "Install missing packages…",
        run: () => void offerPackages(rawLog, () => void compileProject(), setStatus, true),
      },
      "-",
      {
        label: "Download",
        items: [
          { label: "As source", run: needFile(downloadSource) },
          { label: "As PDF", run: downloadPdf, disabled: () => !shownPdf },
        ],
      },
    ],
  },
  {
    label: "Edit",
    items: [
      {
        label: "Undo",
        shortcut: `${MOD}Z`,
        run: needFile(() => {
          undo(view);
          view.focus();
        }),
      },
      {
        label: "Redo",
        shortcut: `${MOD}Y`,
        run: needFile(() => {
          redo(view);
          view.focus();
        }),
      },
      "-",
      { label: "Find", shortcut: `${MOD}F`, run: needFile(() => openSearchPanel(view)) },
      {
        label: "Select all",
        shortcut: `${MOD}A`,
        run: needFile(() => {
          view.focus();
          selectAll(view);
        }),
      },
    ],
  },
  {
    label: "View",
    items: [
      {
        label: "Sidebar",
        checked: sideVisible,
        run: () => {
          toggleSide();
          renderRail();
        },
      },
      "-",
      { label: "Split view", checked: () => getMode() === "split", run: () => setMode("split") },
      { label: "Editor only", checked: () => getMode() === "editor", run: () => setMode("editor") },
      { label: "PDF only", checked: () => getMode() === "pdf", run: () => setMode("pdf") },
      "-",
      { label: "Open PDF in separate tab", run: openPdfTab, disabled: () => !shownPdf },
    ],
  },
  {
    label: "Format",
    items: [
      {
        label: "Bold",
        shortcut: `${MOD}B`,
        run: needTex(() => wrapSelection(view, "\\textbf{", "}")),
      },
      {
        label: "Italics",
        shortcut: `${MOD}I`,
        run: needTex(() => wrapSelection(view, "\\textit{", "}")),
      },
      "-",
      { label: "Numbered list", run: needTex(() => insertList(view, "enumerate")) },
      "-",
      {
        label: "Increase indentation",
        run: needFile(() => {
          indentMore(view);
          view.focus();
        }),
      },
      {
        label: "Decrease indentation",
        run: needFile(() => {
          indentLess(view);
          view.focus();
        }),
      },
    ],
  },
];

// ---------- wiring ----------

initLayout();
buildMenus($("menus"), menus);

initInsertToolbar(toolbarEl, {
  view,
  ready: () => {
    if (!isTex(current)) {
      setStatus("Open a .tex file first.", true);
      return false;
    }
    return true;
  },
  index: getIndex,
  entries: () => entries,
  setStatus,
  upload: async (path, blob) => {
    await api.uploadFile(path, blob);
    await refreshTree();
  },
});

railFiles.addEventListener("click", () => pickTab("files"));
railSearch.addEventListener("click", () => pickTab("search"));
searchInput.addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => void runSearch(), 300);
});
searchInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    window.clearTimeout(searchTimer);
    void runSearch();
  }
});

fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files.length) void uploadFiles(fileInput.files, uploadDir);
  fileInput.value = "";
});

// Drop files from the desktop onto the tree to upload them to the top level.
treeEl.addEventListener("dragover", (ev) => {
  if (ev.dataTransfer?.types.includes("Files")) ev.preventDefault();
});
treeEl.addEventListener("drop", (ev) => {
  if (!ev.dataTransfer?.files.length) return;
  ev.preventDefault();
  void uploadFiles(ev.dataTransfer.files, "");
});

$("save").addEventListener("click", () => void save());
compileBtn.addEventListener("click", () => void compileProject());
downloadBtn.addEventListener("click", downloadPdf);

// Save and compile shortcuts when focus is outside the editor, so the browser's own
// "Save page" never opens. (Inside the editor, its keymap handles them first.)
document.addEventListener("keydown", (ev) => {
  if (!projectId || $("app").hidden) return;
  if (ev.defaultPrevented || ev.altKey || !(ev.ctrlKey || ev.metaKey)) return;
  const key = ev.key.toLowerCase();
  if (key === "s") {
    ev.preventDefault();
    void save();
  } else if (key === "enter" && !ev.shiftKey) {
    ev.preventDefault();
    void compileProject();
  }
});

boxesBtn.addEventListener("click", () => {
  showBoxes = !showBoxes;
  renderProblems();
});
rawBtn.addEventListener("click", () => {
  showRaw = !showRaw;
  renderProblems();
});
$("close-problems").addEventListener("click", () => {
  panelEl.hidden = true;
});

initHistory({ saveAll, onRestored: reloadAfterRestore });

// ---------- PDF zoom and resize ----------

// Ctrl + scroll (or a trackpad pinch) over the preview zooms the PDF.
previewEl.addEventListener(
  "wheel",
  (ev) => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    zoomBy(previewEl, ev.deltaY < 0 ? 1.1 : 1 / 1.1);
    setStatus(`Zoom ${Math.round(getZoom() * 100)}%`);
  },
  { passive: false },
);

// Ctrl + / Ctrl - / Ctrl 0 while the pointer is over the preview.
document.addEventListener("keydown", (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || !previewEl.matches(":hover")) return;
  if (ev.key === "+" || ev.key === "=") zoomBy(previewEl, 1.1);
  else if (ev.key === "-") zoomBy(previewEl, 1 / 1.1);
  else if (ev.key === "0") setZoom(previewEl, 1);
  else return;
  ev.preventDefault();
  setStatus(`Zoom ${Math.round(getZoom() * 100)}%`);
});

// Re-fit the PDF whenever the preview pane changes width (window or divider drag,
// or it being shown again after being hidden).
let lastWidth = 0;
let resizeTimer: number | undefined;
new ResizeObserver(() => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    const w = previewEl.clientWidth;
    if (w > 0 && Math.abs(w - lastWidth) > 2) {
      lastWidth = w;
      rerender(previewEl);
    }
  }, 200);
}).observe(previewEl);

window.addEventListener("beforeunload", (ev) => {
  if (dirty.size > 0) ev.preventDefault();
});

// ---------- opening and leaving a project ----------

function resetState() {
  entries = [];
  current = null;
  states.clear();
  dirty.clear();
  tree.reset();
  imagePath = null;
  imageEl.replaceChildren();
  uploadDir = "";
  pendingCompile = false;
  previewRoot = null;
  shownPdf = null;
  lastRoot = null;
  problems = [];
  rawLog = "";
  showRaw = false;
  index = emptyIndex();
  view.setState(EditorState.create({ doc: "", extensions: [basicSetup] }));
  panelEl.hidden = true;
  downloadBtn.disabled = true;
  clearPdf(previewEl, "Press Compile to build your document.");
  window.clearTimeout(searchTimer);
  searchSeq++;
  searchInput.value = "";
  searchResults.replaceChildren();
  renderHeader();
  renderTree();
  renderRail();
}

export const currentProject = (): string | null => projectId;

/**
 * Save everything and detach from the current project. Returns false if saving failed
 * and the user chose to stay.
 */
export async function leaveProject(): Promise<boolean> {
  if (!projectId) return true;
  try {
    await saveAll();
  } catch {
    if (!confirm("Some changes could not be saved. Leave anyway and lose them?")) return false;
  }
  // Close the History panel, Settings and any popup.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  projectId = null;
  api.setProject(null);
  return true;
}

export async function openProject(
  id: string,
  name: string,
  jump?: { file: string; line: number },
): Promise<void> {
  if (projectId === id) {
    if (jump) await jumpTo(jump.file, jump.line);
    return;
  }
  if (!(await leaveProject())) return;

  api.setProject(id);
  projectId = id;
  projectName = name;
  resetState();
  await refreshTree();

  const first =
    jump?.file ??
    (hasFile(MAIN_FILE)
      ? MAIN_FILE
      : entries.find((e) => e.kind === "file" && /\.tex$/i.test(e.path))?.path);
  if (first) {
    if (jump) await jumpTo(first, jump.line);
    else await openFile(first);
  }
  view.requestMeasure();
}
