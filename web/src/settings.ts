import "./settings.css";
import { BUILTINS, PRESETS } from "./presets";
import type { BuiltIn } from "./presets";
import { FONTS, prefs, setPref } from "./prefs";
import { setRules, validName } from "./rules";
import type { RuleKind } from "./rules";

const root = document.documentElement;
const KEY = "jacaranda.settings.v2";

type Mode = "light" | "dark";
type ThemeId = BuiltIn | "custom";

interface StoredRule {
  kind: RuleKind;
  name: string;
  light: string;
  dark: string;
}
interface Saved {
  theme: ThemeId;
  /** Which built-in theme "Custom" starts from. */
  base: BuiltIn;
  /** Only the colours the user changed, per base theme. */
  overrides: Record<BuiltIn, Record<string, string>>;
  rules: StoredRule[];
}

// ---------- what can be customised ----------

interface Def {
  name: string;
  label: string;
}
const GROUPS: { title: string; items: Def[] }[] = [
  {
    title: "Interface",
    items: [
      { name: "--frame", label: "Sidebar, menu bar and dialog background" },
      { name: "--panel", label: "Problems panel, status bar and History background" },
      { name: "--bg", label: "Page background and button fill" },
      { name: "--border", label: "Borders and dividers" },
      { name: "--text", label: "Interface text" },
      { name: "--muted", label: "Muted text" },
      { name: "--accent", label: "Accent (active stripe, focus ring)" },
      { name: "--accent-strong", label: "Compile button" },
      { name: "--accent-hover", label: "Compile button, hovered" },
      { name: "--accent-text", label: "Compile button text" },
      { name: "--active", label: "Selected file or row, and current line-number box" },
      { name: "--hover", label: "Row hover" },
      { name: "--preview-bg", label: "PDF preview background" },
      { name: "--leaf", label: "Green (checkbox, added badge)" },
      { name: "--leaf-ink", label: "Green text (Download hover)" },
      { name: "--error", label: "Errors" },
      { name: "--warn", label: "Warnings" },
    ],
  },
  {
    title: "Editor",
    items: [
      { name: "--ed-bg", label: "Editor background" },
      { name: "--ed-text", label: "Plain text" },
      { name: "--ed-caret", label: "Cursor" },
      { name: "--ed-select", label: "Selection" },
      { name: "--ed-match-soft", label: "Other matches of the selected word" },
      { name: "--ed-line", label: "Current line (keep it transparent, e.g. #9673b912)" },
      { name: "--ed-gutter-bg", label: "Line-number gutter" },
      { name: "--ed-gutter-text", label: "Line numbers" },
      { name: "--ed-gutter-active", label: "Current line number (text)" },
      { name: "--ed-match", label: "Matching bracket and search hits" },
      { name: "--ed-match-strong", label: "Current search hit" },
      { name: "--ed-nomatch", label: "Unmatched bracket" },
    ],
  },
  {
    title: "Syntax",
    items: [
      { name: "--syn-cmd", label: "Commands (\\textbf, \\frac ...)" },
      { name: "--syn-preamble", label: "\\documentclass, \\usepackage, \\newcommand ..." },
      { name: "--syn-package", label: "Package and class names" },
      { name: "--syn-envcmd", label: "\\begin and \\end" },
      { name: "--syn-envname", label: "Environment names (itemize, tikzpicture ...)" },
      { name: "--syn-doc", label: "{document}" },
      { name: "--syn-section", label: "\\section, \\chapter ..." },
      { name: "--syn-brace", label: "Curly braces { }" },
      { name: "--syn-bracket", label: "Square brackets [ ]" },
      { name: "--syn-math", label: "Math" },
      { name: "--syn-ref", label: "Labels, refs and citation keys" },
      { name: "--syn-num", label: "Numbers" },
      { name: "--syn-comment", label: "Comments" },
      { name: "--syn-error", label: "Syntax errors" },
    ],
  },
  {
    title: "History diffs",
    items: [
      { name: "--diff-add", label: "Added lines" },
      { name: "--diff-del", label: "Removed lines" },
      { name: "--accent-ink", label: "Diff hunk headers" },
    ],
  },
];

const ALL = GROUPS.flatMap((g) => g.items.map((i) => i.name));
const KNOWN = new Set(ALL);

// ---------- helpers ----------

const IDS: BuiltIn[] = BUILTINS.map((b) => b.id);
const isBuiltIn = (v: unknown): v is BuiltIn =>
  typeof v === "string" && (IDS as string[]).includes(v);
const modeOf = (id: BuiltIn): Mode => BUILTINS.find((b) => b.id === id)!.mode;
const labelOf = (id: BuiltIn) => BUILTINS.find((b) => b.id === id)!.label;
const family = (id: BuiltIn) => id.split("-")[0];

/** "#abc", "abc", "#aabbcc" or "#aabbccdd" -> lowercase "#rrggbb[aa]", else null. */
function normHex(s: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s.trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return "#" + h;
}

function systemDefault(): BuiltIn {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "jacaranda-dark"
    : "jacaranda-light";
}

function emptyOverrides(): Record<BuiltIn, Record<string, string>> {
  return { "jacaranda-light": {}, "jacaranda-dark": {}, "contrast-light": {}, "contrast-dark": {} };
}

/** Valid hex values for known variables, dropping any that equal the built-in value. */
function cleanOverrides(src: unknown, id: BuiltIn): Record<string, string> {
  const out: Record<string, string> = {};
  if (!src || typeof src !== "object") return out;
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    if (!KNOWN.has(k) || typeof v !== "string") continue;
    const h = normHex(v);
    if (h && h !== PRESETS[id][k]) out[k] = h;
  }
  return out;
}

function cleanRules(raw: unknown): StoredRule[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredRule[] = [];
  for (const x of raw.slice(0, 100)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (o.kind !== "command" && o.kind !== "environment" && o.kind !== "word") continue;
    if (typeof o.name !== "string") continue;
    out.push({
      kind: o.kind,
      name: o.name.slice(0, 60),
      light: (typeof o.light === "string" && normHex(o.light)) || "#c2410c",
      dark: (typeof o.dark === "string" && normHex(o.dark)) || "#ffa94d",
    });
  }
  return out;
}

// ---------- state ----------

function sanitize(raw: unknown): Saved {
  const start = systemDefault();
  const out: Saved = { theme: start, base: start, overrides: emptyOverrides(), rules: [] };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const base = r.base;
  if (isBuiltIn(base)) out.base = base;
  const theme = r.theme;
  if (theme === "custom" || isBuiltIn(theme)) out.theme = theme;
  const ov = r.overrides;
  if (ov && typeof ov === "object") {
    for (const id of IDS) {
      out.overrides[id] = cleanOverrides((ov as Record<string, unknown>)[id], id);
    }
  }
  out.rules = cleanRules(r.rules);
  return out;
}

function load(): Saved {
  try {
    const s = localStorage.getItem(KEY);
    if (s) return sanitize(JSON.parse(s));
  } catch {
    /* corrupt or unavailable: start fresh */
  }
  return sanitize(null);
}

let saved = load();

const isCustom = () => saved.theme === "custom";
/** The built-in palette currently in use (the base, when Custom is selected). */
const activeBase = (): BuiltIn => (saved.theme === "custom" ? saved.base : saved.theme);
const current = (name: string) => saved.overrides[saved.base][name] ?? PRESETS[saved.base][name];

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    /* ignore */
  }
}

function pushRules() {
  const mode = modeOf(activeBase());
  setRules(
    isCustom() ? saved.rules.map((r) => ({ kind: r.kind, name: r.name, color: r[mode] })) : [],
  );
}

function persistRules() {
  persist();
  pushRules();
}

/** Write every colour of the selected theme onto the page. */
function applyTheme() {
  const base = activeBase();
  const pal = PRESETS[base];
  const ov = isCustom() ? saved.overrides[base] : {};
  root.dataset.theme = modeOf(base);
  for (const n of ALL) root.style.setProperty(n, ov[n] ?? pal[n]);
  pushRules();
}

// ---------- the pop-up ----------

const overlay = document.createElement("div");
overlay.id = "settings-overlay";
overlay.hidden = true;
overlay.innerHTML = `
  <div id="settings" role="dialog" aria-label="Settings">
    <header class="s-head">
      <strong>Settings</strong>
      <button class="icon" id="s-close" title="Close (Esc)">✕</button>
    </header>
    <div class="s-main">
      <nav class="s-nav">
        <button data-tab="editor">Editor</button>
        <button data-tab="spelling">Spelling and language</button>
        <button data-tab="appearance">Appearance</button>
      </nav>
      <div class="s-content">

        <section data-panel="editor" hidden>
          <label class="s-check"><input type="checkbox" id="p-compile" /> Compile on save</label>
          <p class="s-hint">Recompile whenever you save a .tex or .bib file (Ctrl+S or the Save button).</p>
        </section>

        <section data-panel="spelling" hidden>
          <label class="s-check"><input type="checkbox" id="p-spell" /> Check spelling while typing</label>
          <div class="s-field">
            <label for="p-lang">Language</label>
            <select id="p-lang"><option value="en-US">English (American)</option></select>
          </div>
          <p class="s-hint">
            Uses your browser's spell checker, which may also underline some LaTeX commands.
            More languages can be added later.
          </p>
        </section>

        <section data-panel="appearance" hidden>
          <div class="s-field">
            <label for="s-theme">Theme</label>
            <select id="s-theme"></select>
          </div>
          <p class="s-hint" id="s-theme-hint"></p>
          <div class="s-field">
            <label for="p-size">Font size</label>
            <input type="number" id="p-size" min="8" max="40" step="1" />
          </div>
          <div class="s-field">
            <label for="p-font">Font family</label>
            <select id="p-font"></select>
          </div>
          <div class="s-field">
            <label for="p-lh">Line height</label>
            <input type="number" id="p-lh" min="1" max="3" step="0.05" />
          </div>

          <div id="s-custom" hidden>
            <hr />
            <div class="s-field">
              <label for="s-base">Based on</label>
              <select id="s-base"></select>
            </div>
            <p class="s-hint" id="s-mode"></p>
            <div class="s-actions">
              <button id="s-reset-mode">Reset these colours</button>
              <button id="s-reset-all">Reset whole custom theme</button>
            </div>
            <div id="s-groups"></div>
            <details class="s-group" open>
              <summary>Custom highlighting rules</summary>
              <p class="s-hint s-pad">
                Colour one specific command (name without the backslash), environment or word.
                Custom rules win over the categories above, and apply only in Custom.
              </p>
              <div id="s-rules"></div>
              <div class="s-pad"><button id="s-add-rule">+ Add rule</button></div>
            </details>
            <details class="s-group">
              <summary>Share or back up</summary>
              <div class="s-pad">
                <textarea id="s-json" rows="7" spellcheck="false"
                  placeholder="Press Export to see your settings here, or paste settings and press Import."></textarea>
                <div class="s-actions">
                  <button id="s-export">Export</button>
                  <button id="s-import">Import</button>
                </div>
                <div class="s-hint" id="s-msg"></div>
              </div>
            </details>
          </div>
        </section>

      </div>
    </div>
  </div>
`;
document.body.append(overlay);

const q = <T extends HTMLElement>(sel: string) => overlay.querySelector(sel) as T;
const themeSel = q<HTMLSelectElement>("#s-theme");
const themeHint = q("#s-theme-hint");
const customEl = q("#s-custom");
const baseSel = q<HTMLSelectElement>("#s-base");
const groupsEl = q("#s-groups");
const rulesEl = q("#s-rules");
const modeEl = q("#s-mode");
const resetModeBtn = q<HTMLButtonElement>("#s-reset-mode");
const jsonEl = q<HTMLTextAreaElement>("#s-json");
const msgEl = q("#s-msg");
const compileChk = q<HTMLInputElement>("#p-compile");
const spellChk = q<HTMLInputElement>("#p-spell");
const sizeIn = q<HTMLInputElement>("#p-size");
const fontSel = q<HTMLSelectElement>("#p-font");
const lhIn = q<HTMLInputElement>("#p-lh");

for (const b of BUILTINS) {
  themeSel.append(new Option(b.label, b.id));
  baseSel.append(new Option(b.label, b.id));
}
themeSel.append(new Option("Custom…", "custom"));
for (const f of FONTS) fontSel.append(new Option(f.label, f.id));

// ---------- tabs ----------

let tab = "editor";
function showTab(name: string) {
  tab = name;
  overlay.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === name);
  });
  overlay.querySelectorAll<HTMLElement>("[data-panel]").forEach((p) => {
    p.hidden = p.dataset.panel !== name;
  });
}
overlay.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => {
  b.addEventListener("click", () => showTab(b.dataset.tab ?? "editor"));
});

// ---------- preferences ----------

compileChk.addEventListener("change", () => setPref("compileOnSave", compileChk.checked));
spellChk.addEventListener("change", () => setPref("spellcheck", spellChk.checked));
fontSel.addEventListener("change", () => setPref("fontFamily", fontSel.value));
sizeIn.addEventListener("input", () => {
  const n = Number(sizeIn.value);
  if (sizeIn.value !== "" && n >= 8 && n <= 40) setPref("fontSize", n);
});
lhIn.addEventListener("input", () => {
  const n = Number(lhIn.value);
  if (lhIn.value !== "" && n >= 1 && n <= 3) setPref("lineHeight", n);
});

function syncPrefs() {
  compileChk.checked = prefs.compileOnSave;
  spellChk.checked = prefs.spellcheck;
  sizeIn.value = String(prefs.fontSize);
  fontSel.value = prefs.fontFamily;
  lhIn.value = String(prefs.lineHeight);
}

// ---------- colour fields ----------

interface Field {
  set(hex: string): void;
  resetBtn: HTMLButtonElement;
}
const fields = new Map<string, Field>();

/** A colour picker plus a hex box that stay in sync. `onChange` gets a valid hex. */
function colorField(initial: string, onChange: (hex: string) => void) {
  const picker = document.createElement("input");
  picker.type = "color";
  const text = document.createElement("input");
  text.type = "text";
  text.className = "hex";
  text.maxLength = 9;
  text.spellcheck = false;

  const set = (hex: string) => {
    text.value = hex;
    picker.value = hex.slice(0, 7);
    text.classList.remove("bad");
  };
  set(initial);

  picker.addEventListener("input", () => {
    const cur = normHex(text.value) ?? "";
    const alpha = cur.length === 9 ? cur.slice(7) : "";
    const hex = picker.value + alpha;
    text.value = hex;
    text.classList.remove("bad");
    onChange(hex);
  });
  text.addEventListener("input", () => {
    const h = normHex(text.value);
    if (h) {
      picker.value = h.slice(0, 7);
      text.classList.remove("bad");
      onChange(h);
    } else {
      text.classList.add("bad");
    }
  });
  text.addEventListener("blur", () => {
    const h = normHex(text.value);
    if (h) text.value = h;
  });
  return { picker, text, set };
}

function setVar(name: string, hex: string) {
  const ov = saved.overrides[saved.base];
  if (hex === PRESETS[saved.base][name]) delete ov[name];
  else ov[name] = hex;
  root.style.setProperty(name, hex);
  persist();
  const f = fields.get(name);
  if (f) f.resetBtn.hidden = !(name in ov);
}

function clearVar(name: string) {
  delete saved.overrides[saved.base][name];
  root.style.setProperty(name, PRESETS[saved.base][name]);
  persist();
  const f = fields.get(name);
  if (f) f.resetBtn.hidden = true;
}

function buildGroups() {
  groupsEl.replaceChildren();
  fields.clear();
  const ov = saved.overrides[saved.base];
  for (const g of GROUPS) {
    const d = document.createElement("details");
    d.className = "s-group";
    d.open = g.title !== "History diffs";
    const s = document.createElement("summary");
    s.textContent = g.title;
    d.append(s);

    for (const def of g.items) {
      const row = document.createElement("div");
      row.className = "s-row";
      const label = document.createElement("span");
      label.textContent = def.label;
      label.title = def.name;

      const f = colorField(current(def.name), (hex) => setVar(def.name, hex));
      const reset = document.createElement("button");
      reset.className = "icon";
      reset.textContent = "↺";
      reset.title = "Reset to the base theme's colour";
      reset.hidden = !(def.name in ov);
      reset.addEventListener("click", () => {
        clearVar(def.name);
        f.set(current(def.name));
      });

      fields.set(def.name, { set: f.set, resetBtn: reset });
      row.append(label, f.picker, f.text, reset);
      d.append(row);
    }
    groupsEl.append(d);
  }
}

const PLACEHOLDER: Record<RuleKind, string> = {
  command: "textbf",
  environment: "tikzpicture",
  word: "TODO",
};

function renderRules() {
  const mode = modeOf(saved.base);
  rulesEl.replaceChildren();
  saved.rules.forEach((r, i) => {
    const row = document.createElement("div");
    row.className = "s-rule";

    const kind = document.createElement("select");
    for (const [v, t] of [
      ["command", "Command"],
      ["environment", "Environment"],
      ["word", "Word"],
    ]) {
      kind.append(new Option(t, v));
    }
    kind.value = r.kind;

    const name = document.createElement("input");
    name.type = "text";
    name.className = "s-name";
    name.spellcheck = false;
    name.value = r.name;
    name.placeholder = PLACEHOLDER[r.kind];
    const check = () => name.classList.toggle("bad", r.name !== "" && !validName(r.kind, r.name));
    check();

    kind.addEventListener("change", () => {
      r.kind = kind.value as RuleKind;
      name.placeholder = PLACEHOLDER[r.kind];
      check();
      persistRules();
    });
    name.addEventListener("input", () => {
      r.name = name.value.trim();
      check();
      persistRules();
    });

    const f = colorField(r[mode], (hex) => {
      r[mode] = hex;
      persistRules();
    });

    const del = document.createElement("button");
    del.className = "icon";
    del.textContent = "✕";
    del.title = "Delete rule";
    del.addEventListener("click", () => {
      saved.rules.splice(i, 1);
      persistRules();
      renderRules();
    });

    row.append(kind, name, f.picker, f.text, del);
    rulesEl.append(row);
  });
}

function refreshAll() {
  syncPrefs();
  themeSel.value = saved.theme;
  customEl.hidden = !isCustom();
  if (!isCustom()) {
    themeHint.textContent = "Choose Custom… to change individual colours.";
    return;
  }
  themeHint.textContent = "";
  baseSel.value = saved.base;
  modeEl.textContent =
    `Starting from ${labelOf(saved.base)}. Only the colours you change are stored, ` +
    `and each base theme keeps its own changes.`;
  buildGroups();
  renderRules();
}

// ---------- theme actions ----------

themeSel.addEventListener("change", () => {
  saved.theme = themeSel.value === "custom" ? "custom" : (themeSel.value as BuiltIn);
  persist();
  applyTheme();
  refreshAll();
});

baseSel.addEventListener("change", () => {
  saved.base = baseSel.value as BuiltIn;
  persist();
  applyTheme();
  refreshAll();
});

q("#s-add-rule").addEventListener("click", () => {
  saved.rules.push({ kind: "environment", name: "", light: "#c2410c", dark: "#ffa94d" });
  persist();
  renderRules();
  (rulesEl.querySelector(".s-rule:last-child .s-name") as HTMLInputElement | null)?.focus();
});

resetModeBtn.addEventListener("click", () => {
  if (!confirm(`Reset the colours you changed on ${labelOf(saved.base)}? Custom rules are kept.`)) {
    return;
  }
  saved.overrides[saved.base] = {};
  persist();
  applyTheme();
  refreshAll();
});

q("#s-reset-all").addEventListener("click", () => {
  if (!confirm("Reset all custom colours (every base theme) and delete all custom rules?")) return;
  saved.overrides = emptyOverrides();
  saved.rules = [];
  persist();
  applyTheme();
  refreshAll();
});

/** Export format: { base, light, dark, rules } for the current theme family. */
q("#s-export").addEventListener("click", () => {
  const fam = family(saved.base);
  const data = {
    base: saved.base,
    light: saved.overrides[`${fam}-light` as BuiltIn],
    dark: saved.overrides[`${fam}-dark` as BuiltIn],
    rules: saved.rules,
  };
  jsonEl.value = JSON.stringify(data, null, 2);
  jsonEl.select();
  navigator.clipboard?.writeText(jsonEl.value).then(
    () => (msgEl.textContent = "Copied to the clipboard."),
    () => (msgEl.textContent = "Select the text above and copy it."),
  );
});

/**
 * Import { light, dark, rules } (and optionally base). The palettes become changes on
 * top of the built-in themes of the same family, and Custom is selected.
 */
q("#s-import").addEventListener("click", () => {
  try {
    const o: unknown = JSON.parse(jsonEl.value);
    if (!o || typeof o !== "object") throw new Error("not an object");
    const r = o as Record<string, unknown>;
    const b = r.base;
    const base = isBuiltIn(b) ? b : saved.base;
    const fam = family(base);
    let any = isBuiltIn(b);
    for (const m of ["light", "dark"] as const) {
      const src = r[m];
      if (src && typeof src === "object") {
        const id = `${fam}-${m}` as BuiltIn;
        saved.overrides[id] = cleanOverrides(src, id);
        any = true;
      }
    }
    const rules = cleanRules(r.rules);
    if (rules.length) {
      saved.rules = rules;
      any = true;
    }
    if (!any) throw new Error("nothing to import");
    saved.base = base;
    saved.theme = "custom";
    persist();
    applyTheme();
    refreshAll();
    msgEl.textContent = "Imported.";
  } catch {
    msgEl.textContent = "That isn't valid settings JSON.";
  }
});

// ---------- open and close ----------

const close = () => {
  overlay.hidden = true;
};
document.getElementById("open-settings")?.addEventListener("click", () => {
  if (!overlay.hidden) return close();
  refreshAll();
  showTab(tab);
  overlay.hidden = false;
});
q("#s-close").addEventListener("click", close);

// Close when the press and the release both land outside the box.
let downOnBackdrop = false;
overlay.addEventListener("mousedown", (e) => {
  downOnBackdrop = e.target === overlay;
});
overlay.addEventListener("click", (e) => {
  if (downOnBackdrop && e.target === overlay) close();
  downOnBackdrop = false;
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && !overlay.hidden) close();
});

applyTheme();
