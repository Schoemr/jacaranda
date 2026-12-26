import { el } from "./ui";

export interface MenuEntry {
  label: string;
  shortcut?: string;
  run?: () => void;
  checked?: () => boolean;
  disabled?: () => boolean;
  /** Makes this a submenu. */
  items?: MenuItem[];
}
/** "-" is a separator line. */
export type MenuItem = MenuEntry | "-";

export interface MenuDef {
  label: string;
  items: MenuItem[];
}

function renderItems(panel: HTMLElement, items: MenuItem[], closeAll: () => void): void {
  panel.replaceChildren();
  for (const item of items) {
    if (item === "-") {
      panel.append(el("div", "menu-sep"));
      continue;
    }
    const disabled = item.disabled?.() ?? false;
    const row = el("div", "menu-item");
    if (disabled) row.classList.add("disabled");
    row.append(
      el("span", "menu-check", item.checked?.() ? "✓" : ""),
      el("span", "menu-label", item.label),
      el("span", "menu-short", item.items ? "›" : (item.shortcut ?? "")),
    );
    if (item.items) {
      row.classList.add("has-sub");
      const sub = el("div", "menu-panel sub");
      renderItems(sub, item.items, closeAll);
      row.append(sub);
    } else {
      row.addEventListener("click", () => {
        if (disabled) return;
        closeAll();
        item.run?.();
      });
    }
    panel.append(row);
  }
}

/** Build a row of drop-down menus inside `host`. */
export function buildMenus(host: HTMLElement, defs: MenuDef[]): void {
  let openIdx = -1;
  const wraps: HTMLElement[] = [];
  const panels: HTMLElement[] = [];

  const closeAll = () => {
    wraps.forEach((w) => w.classList.remove("open"));
    openIdx = -1;
  };
  const open = (i: number) => {
    closeAll();
    renderItems(panels[i], defs[i].items, closeAll); // refresh ticks and disabled states
    wraps[i].classList.add("open");
    openIdx = i;
  };

  defs.forEach((d, i) => {
    const wrap = el("div", "menu-wrap");
    const title = el("button", "menu-title", d.label);
    title.type = "button";
    const panel = el("div", "menu-panel");
    title.addEventListener("click", () => (openIdx === i ? closeAll() : open(i)));
    title.addEventListener("mouseenter", () => {
      if (openIdx >= 0 && openIdx !== i) open(i);
    });
    wrap.append(title, panel);
    host.append(wrap);
    wraps.push(wrap);
    panels.push(panel);
  });

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (openIdx >= 0 && !host.contains(e.target as Node)) closeAll();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && openIdx >= 0) closeAll();
  });
}
