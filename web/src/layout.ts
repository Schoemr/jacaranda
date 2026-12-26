// Pane sizes, drag-to-resize, and which panes are shown. Remembered between visits.

export type ViewMode = "split" | "editor" | "pdf";

interface State {
  side: boolean;
  mode: ViewMode;
  sideW: number;
  pdfW: number;
}

const KEY = "jacaranda.layout.v1";
const SIDE_DEFAULT = 240;
const pdfDefault = () => Math.round(Math.max(320, window.innerWidth * 0.4));

const body = document.getElementById("body") as HTMLElement;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function load(): State {
  const st: State = { side: window.innerWidth > 860, mode: "split", sideW: SIDE_DEFAULT, pdfW: pdfDefault() };
  try {
    const s = localStorage.getItem(KEY);
    if (s) {
      const o = JSON.parse(s) as Record<string, unknown>;
      if (typeof o.side === "boolean") st.side = o.side;
      if (o.mode === "split" || o.mode === "editor" || o.mode === "pdf") st.mode = o.mode;
      if (typeof o.sideW === "number") st.sideW = clamp(o.sideW, 140, 520);
      if (typeof o.pdfW === "number") st.pdfW = clamp(o.pdfW, 200, 4000);
    }
  } catch {
    /* defaults */
  }
  return st;
}

const st = load();

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(st));
  } catch {
    /* ignore */
  }
}

function apply() {
  body.dataset.mode = st.mode;
  body.dataset.side = st.side ? "1" : "0";
  body.style.setProperty("--side-w", `${st.sideW}px`);
  body.style.setProperty("--pdf-w", `${st.pdfW}px`);
}

export const getMode = (): ViewMode => st.mode;
export const sideVisible = (): boolean => st.side;

export function setMode(m: ViewMode): void {
  st.mode = m;
  save();
  apply();
}

export function toggleSide(): void {
  st.side = !st.side;
  save();
  apply();
}

function drag(
  handle: HTMLElement,
  onMove: (x: number, rect: DOMRect) => void,
  reset: () => void,
): void {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("drag");
    document.body.classList.add("dragging");
    const move = (ev: PointerEvent) => onMove(ev.clientX, body.getBoundingClientRect());
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      handle.classList.remove("drag");
      document.body.classList.remove("dragging");
      save();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
  handle.addEventListener("dblclick", () => {
    reset();
    save();
    apply();
  });
}

export function initLayout(): void {
  apply();
  drag(
    document.getElementById("rz-side") as HTMLElement,
    (x, rect) => {
      st.sideW = clamp(x - rect.left, 140, Math.min(520, rect.width - 420));
      apply();
    },
    () => {
      st.sideW = SIDE_DEFAULT;
    },
  );
  drag(
    document.getElementById("rz-pdf") as HTMLElement,
    (x, rect) => {
      const used = st.side ? st.sideW : 0;
      st.pdfW = clamp(rect.right - x, 200, rect.width - used - 260);
      apply();
    },
    () => {
      st.pdfW = pdfDefault();
    },
  );
}
