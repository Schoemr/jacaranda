// Small shared UI helpers: icons, popups and dialogs.

const ICONS: Record<string, string> = {
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  download: '<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M5 20h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  link:
    '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  cite: '<path d="M5 4h13a1 1 0 0 1 1 1v14H6a1 1 0 0 0-1 1z"/><path d="M5 4v16"/>',
  image:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-8 9"/>',
  table:
    '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>',
  list:
    '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
};

export function icon(name: string, size = 16): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`
  );
}

/** Fill every element that has a data-icon attribute with its icon. */
export function applyIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-icon]").forEach((e) => {
    e.innerHTML = icon(e.dataset.icon ?? "");
  });
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---------- popups (small menus anchored to a button) ----------

let popupClose: (() => void) | null = null;
let popupAnchor: HTMLElement | null = null;

export function closePopup(): void {
  popupClose?.();
}

/** Show a popup under `anchor`. Calling it again for the same anchor closes it. */
export function showPopup(
  anchor: HTMLElement,
  build: (box: HTMLElement, close: () => void) => void,
): void {
  const same = popupAnchor === anchor;
  closePopup();
  if (same) return;

  const box = el("div", "popup");
  const onDown = (e: PointerEvent) => {
    const t = e.target as Node;
    if (!box.contains(t) && !anchor.contains(t)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const close = () => {
    box.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    popupClose = null;
    popupAnchor = null;
  };

  build(box, close);
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - box.offsetWidth - 4))}px`;
  box.style.top = `${r.bottom + 4}px`;
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  popupClose = close;
  popupAnchor = anchor;
}

/** Add a list of plain text buttons to a popup. */
export function popupItems(
  box: HTMLElement,
  close: () => void,
  items: [label: string, run: () => void][],
): void {
  for (const [label, run] of items) {
    const b = el("button", "popup-item", label);
    b.type = "button";
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      close();
      run();
    });
    box.append(b);
  }
}

// ---------- dialogs (centered, closed by clicking outside or Esc) ----------

export function showDialog(
  title: string,
  build: (body: HTMLElement, close: () => void) => void,
  opts: { width?: number; onClose?: () => void } = {},
): () => void {
  const overlay = el("div", "overlay");
  const box = el("div", "dialog");
  if (opts.width) box.style.width = `min(${opts.width}px, 94vw)`;

  const head = el("div", "dialog-head");
  const x = el("button", "icon", "✕");
  x.type = "button";
  x.title = "Close (Esc)";
  head.append(el("strong", undefined, title), x);
  const body = el("div", "dialog-body");
  box.append(head, body);
  overlay.append(box);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  const close = () => {
    if (!overlay.isConnected) return;
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    opts.onClose?.();
  };

  // Close only when the press and the release both happen on the backdrop,
  // so dragging a text selection out of the dialog doesn't dismiss it.
  let downOnBackdrop = false;
  overlay.addEventListener("mousedown", (e) => {
    downOnBackdrop = e.target === overlay;
  });
  overlay.addEventListener("click", (e) => {
    if (downOnBackdrop && e.target === overlay) close();
    downOnBackdrop = false;
  });
  x.addEventListener("click", close);
  document.addEventListener("keydown", onKey, true);

  build(body, close);
  document.body.append(overlay);
  body.querySelector<HTMLElement>("input, select, textarea")?.focus();
  return close;
}
