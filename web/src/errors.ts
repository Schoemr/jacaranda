export type Severity = "error" | "warning" | "box";

export interface Problem {
  severity: Severity;
  /** Project-relative file, or null when unknown or outside the project. */
  file: string | null;
  line: number | null;
  /** Short location text for the list, e.g. "main.tex:12". */
  label: string;
  message: string;
  /** The source line TeX printed after the error (the `l.12 ...` line). */
  context?: string;
}

const FILE_LINE =
  /^((?:\.\/)?[^\s:()]+\.(?:tex|sty|cls|clo|def|cfg|ltx|bib|cbx|bbx|lbx|tikz)):(\d+): (.*)$/;
const CONTEXT = /^l\.\d+ ?(.*)$/;
const WARNING = /^(LaTeX|Package \S+|Class \S+) Warning: (.*)$/;
const BOX = /^(Overfull|Underfull) \\([hv])box \((.*?)\)/;
const BOX_LINE = /(?:at lines?|detected at line) (\d+)/;
const BANG = /^! (.*)$/;
const INPUT_LINE = /\s*on input line (\d+)\.?/;
/** Warnings that only repeat information from other warnings. */
const NOISE = /There were undefined references|Label\(s\) may have changed|Please \(re\)run/;
/** Lines that end a multi-line warning. */
const STOP = /^(!|\.\/|\(\.\/|Overfull|Underfull|LaTeX |Package |Class )/;
/** TeX wraps log lines at this width, without adding a space. */
const WRAP = 79;

const RANK: Record<Severity, number> = { error: 0, warning: 1, box: 2 };

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Extract errors and warnings from a LaTeX .log (or latexmk output).
 * `main` is the project-relative main file, e.g. "main.tex".
 */
export function parseLog(log: string, main: string): Problem[] {
  const lines = log.split(/\r?\n/);

  // Warnings only give "input line N", not the file. If the log shows any other
  // project .tex file being opened we can't tell which one, so we don't guess.
  const opened = new Set<string>();
  for (const m of log.matchAll(/\(\.\/([^\s()]+\.tex)/g)) opened.add(m[1]);
  opened.delete(main);
  const lineFile: string | null = opened.size === 0 ? main : null;

  const out: Problem[] = [];
  const seen = new Set<string>();
  const add = (p: Problem) => {
    const key = `${p.severity}|${p.file}|${p.line}|${p.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };

  let sawFileLineError = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 1. ./main.tex:12: Undefined control sequence.
    const fl = FILE_LINE.exec(line);
    if (fl) {
      sawFileLineError = true;
      const raw = fl[1].replace(/^\.\//, "");
      const n = Number(fl[2]);
      const inProject = !raw.startsWith("/");
      let context: string | undefined;
      for (let j = i + 1; j < Math.min(i + 10, lines.length); j++) {
        if (FILE_LINE.test(lines[j])) break;
        const c = CONTEXT.exec(lines[j]);
        if (c) {
          context = c[1].trim() || undefined;
          break;
        }
      }
      add({
        severity: "error",
        file: inProject ? raw : null,
        line: n,
        label: `${inProject ? raw : basename(raw)}:${n}`,
        message: fl[3],
        context,
      });
      continue;
    }

    // 2. LaTeX Warning: ... / Package foo Warning: ...
    const w = WARNING.exec(line);
    if (w) {
      let text = w[2];
      let prevLen = line.length;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const next = lines[j];
        if (next.trim() === "" || STOP.test(next)) break;
        const piece = next.replace(/^\(\S+\)\s*/, "");
        text += (prevLen >= WRAP ? "" : " ") + piece.trim();
        prevLen = next.length;
      }
      if (NOISE.test(text)) continue;

      let n: number | null = null;
      const il = INPUT_LINE.exec(text);
      if (il) {
        n = Number(il[1]);
        text = text.replace(INPUT_LINE, "");
      }
      text = text.trim();
      const kind = w[1];
      const name = kind === "LaTeX" ? "" : `${kind.split(" ")[1]}: `;
      add({
        severity: "warning",
        file: n !== null ? lineFile : null,
        line: n,
        label: n !== null ? `${lineFile ?? "line"}:${n}`.replace(/^line:/, "line ") : "",
        message: name + text,
      });
      continue;
    }

    // 3. Overfull \hbox (30.0pt too wide) in paragraph at lines 10--12
    const b = BOX.exec(line);
    if (b) {
      const bl = BOX_LINE.exec(line);
      const n = bl ? Number(bl[1]) : null;
      add({
        severity: "box",
        file: n !== null ? lineFile : null,
        line: n,
        label: n !== null ? `${lineFile ?? "line"}:${n}`.replace(/^line:/, "line ") : "",
        message: `${b[1]} \\${b[2]}box (${b[3]})`,
      });
    }
  }

  // 4. Fatal errors with no file:line (only worth showing if nothing better was found).
  if (!sawFileLineError) {
    for (const line of lines) {
      const m = BANG.exec(line);
      if (m) {
        add({ severity: "error", file: null, line: null, label: "", message: m[1].trim() });
      }
    }
  }

  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}
