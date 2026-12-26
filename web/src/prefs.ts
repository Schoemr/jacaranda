// User preferences (not colours): editor behaviour, spelling and fonts.

export const FONTS = [
  { id: "mono", label: "Default monospace", css: 'ui-monospace, "Cascadia Code", Consolas, monospace' },
  { id: "consolas", label: "Consolas", css: 'Consolas, "Courier New", monospace' },
  { id: "courier", label: "Courier New", css: '"Courier New", Courier, monospace' },
  { id: "menlo", label: "Menlo / Monaco", css: 'Menlo, Monaco, "DejaVu Sans Mono", monospace' },
  { id: "serif", label: "Serif (Georgia)", css: 'Georgia, "Times New Roman", serif' },
  { id: "sans", label: "Sans-serif (system)", css: 'system-ui, "Segoe UI", sans-serif' },
];

export interface Prefs {
  compileOnSave: boolean;
  spellcheck: boolean;
  language: string;
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
}

const KEY = "jacaranda.prefs.v1";
const DEFAULTS: Prefs = {
  compileOnSave: true,
  spellcheck: true,
  language: "en-US",
  fontSize: 14,
  fontFamily: "mono",
  lineHeight: 1.4,
};

function load(): Prefs {
  const p: Prefs = { ...DEFAULTS };
  try {
    if (localStorage.getItem("jacaranda.compileOnSave") === "0") p.compileOnSave = false;
    const s = localStorage.getItem(KEY);
    if (s) {
      const o = JSON.parse(s) as Record<string, unknown>;
      if (typeof o.compileOnSave === "boolean") p.compileOnSave = o.compileOnSave;
      if (typeof o.spellcheck === "boolean") p.spellcheck = o.spellcheck;
      if (typeof o.fontSize === "number" && o.fontSize >= 8 && o.fontSize <= 40) {
        p.fontSize = o.fontSize;
      }
      if (typeof o.fontFamily === "string" && FONTS.some((f) => f.id === o.fontFamily)) {
        p.fontFamily = o.fontFamily;
      }
      if (typeof o.lineHeight === "number" && o.lineHeight >= 1 && o.lineHeight <= 3) {
        p.lineHeight = o.lineHeight;
      }
    }
  } catch {
    /* defaults */
  }
  return p;
}

export const prefs: Prefs = load();

const listeners = new Set<() => void>();
export const onPrefs = (fn: () => void) => void listeners.add(fn);

export function applyPrefs(): void {
  const root = document.documentElement;
  root.style.setProperty("--ed-font-size", `${prefs.fontSize}px`);
  root.style.setProperty(
    "--ed-font-family",
    (FONTS.find((f) => f.id === prefs.fontFamily) ?? FONTS[0]).css,
  );
  root.style.setProperty("--ed-line-height", String(prefs.lineHeight));
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  prefs[key] = value;
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
  applyPrefs();
  listeners.forEach((fn) => fn());
}

applyPrefs();
