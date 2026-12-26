import type { Entry } from "./api";
import { ic } from "./icons";
import { el, popupItems, showPopup } from "./ui";
import "./tree.css";

export interface TreeHost {
  entries(): Entry[];
  current(): string | null;
  projectName(): string;
  /** True for files that should not be listed (LaTeX build output). */
  hidden(path: string, all: Set<string>): boolean;
  isDirty(path: string): boolean;
  open(path: string): void;
  /** Create on the server only; the tree refreshes itself afterwards. */
  create(kind: "file" | "dir", path: string): Promise<void>;
  refresh(): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Returns the path of the copy. */
  duplicate(path: string): Promise<string | null>;
  /** Returns false if the user cancelled. */
  remove(path: string): Promise<boolean>;
  upload(dir: string): void;
  uploadFiles(files: FileList, dir: string): void;
  showTree(): void;
  closeSidebar(): void;
  status(msg: string, isError?: boolean): void;
}

export interface TreeApi {
  render(): void;
  startCreate(kind: "file" | "dir", parent?: string): void;
  startRename(path: string): void;
  toggleAll(): void;
  /** Mark a file as selected and make sure it is visible. */
  reveal(path: string): void;
  focusDir(): string;
  reset(): void;
}

type Kind = "file" | "dir";
type SortMode = "name" | "name-desc" | "type";
type MenuItem = [label: string, hint: string, run: () => void] | "-";

interface Creating {
  kind: Kind;
  parent: string;
  text: string;
  busy: boolean;
}
interface Renaming {
  path: string;
  dir: boolean;
  text: string;
  busy: boolean;
}
interface TNode {
  name: string;
  path: string;
  entry: Entry | null;
  children: TNode[];
}

const INDENT = 16;
const SORT_KEY = "jacaranda.treeSort";
const DRAG_TYPE = "application/x-jacaranda-path";
const IMAGE = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
const SORTS: [SortMode, string][] = [
  ["name", "Name (A to Z)"],
  ["name-desc", "Name (Z to A)"],
  ["type", "File type"],
];

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const within = (p: string, base: string) => p === base || p.startsWith(base + "/");
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function loadSort(): SortMode {
  try {
    const v = localStorage.getItem(SORT_KEY);
    if (v === "name" || v === "name-desc" || v === "type") return v;
  } catch {
    /* default */
  }
  return "name";
}

// ---------- context menu ----------

let closeMenu: (() => void) | null = null;

function showMenu(x: number, y: number, items: MenuItem[]): void {
  closeMenu?.();
  const box = el("div", "ctx-menu");
  box.setAttribute("role", "menu");

  const onDown = (e: PointerEvent) => {
    if (!box.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  const close = () => {
    box.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", close);
    closeMenu = null;
  };

  for (const it of items) {
    if (it === "-") {
      box.append(el("div", "ctx-sep"));
      continue;
    }
    const [label, hint, run] = it;
    const b = el("button", "ctx-item");
    b.type = "button";
    b.append(el("span", undefined, label), el("span", "ctx-hint", hint));
    b.addEventListener("click", () => {
      close();
      run();
    });
    box.append(b);
  }

  document.body.append(box);
  box.style.left = `${Math.max(4, Math.min(x, window.innerWidth - box.offsetWidth - 4))}px`;
  box.style.top = `${Math.max(4, Math.min(y, window.innerHeight - box.offsetHeight - 4))}px`;
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", close);
  closeMenu = close;
}

// ---------- the tree ----------

export function initTree(host: TreeHost): TreeApi {
  const treeEl = document.getElementById("tree") as HTMLElement;
  const titleBtn = document.getElementById("tree-title") as HTMLButtonElement;
  const plusBtn = document.getElementById("tree-plus") as HTMLButtonElement;
  const sortBtn = document.getElementById("tree-sort") as HTMLButtonElement;
  const closeBtn = document.getElementById("tree-close") as HTMLButtonElement;
  sortBtn.innerHTML = ic("sort");
  closeBtn.innerHTML = ic("close");
  treeEl.tabIndex = 0;

  const collapsed = new Set<string>();
  let selected: string | null = null; // "" is the project root
  let focusDir = "";
  let creating: Creating | null = null;
  let renaming: Renaming | null = null;
  let sortMode = loadSort();
  let dragPath: string | null = null;

  const exists = (p: string) => host.entries().some((e) => e.path.toLowerCase() === p.toLowerCase());
  const isDir = (p: string) => p === "" || host.entries().some((e) => e.kind === "dir" && e.path === p);

  function expandTo(path: string) {
    let p = "";
    for (const part of dirOf(path).split("/").filter(Boolean)) {
      p = p ? `${p}/${part}` : part;
      collapsed.delete(p);
    }
  }

  function select(path: string) {
    selected = path;
    focusDir = isDir(path) ? path : dirOf(path);
  }

  function clearEdits() {
    creating = null;
    renaming = null;
  }

  // ----- building the rows -----

  function buildTree(list: Entry[]): TNode {
    const root: TNode = { name: "", path: "", entry: null, children: [] };
    const dirs = new Map<string, TNode>([["", root]]);
    for (const e of list) {
      // The API lists a directory before its contents, so the parent exists already.
      const i = e.path.lastIndexOf("/");
      const parent = dirs.get(i < 0 ? "" : e.path.slice(0, i));
      if (!parent) continue;
      const node: TNode = { name: e.path.slice(i + 1), path: e.path, entry: e, children: [] };
      parent.children.push(node);
      if (e.kind === "dir") dirs.set(e.path, node);
    }
    const byName = (a: TNode, b: TNode) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    const ext = (n: TNode) => (n.name.includes(".") ? n.name.slice(n.name.lastIndexOf(".") + 1).toLowerCase() : "");
    const sort = (n: TNode) => {
      n.children.sort((a, b) => {
        const ad = a.entry?.kind === "dir" ? 0 : 1;
        const bd = b.entry?.kind === "dir" ? 0 : 1;
        if (ad !== bd) return ad - bd; // folders first
        if (sortMode === "name-desc") return byName(b, a);
        if (sortMode === "type" && ad === 1) return ext(a).localeCompare(ext(b)) || byName(a, b);
        return byName(a, b);
      });
      n.children.forEach(sort);
    };
    sort(root);
    return root;
  }

  function moreButton(path: string): HTMLButtonElement {
    const b = el("button", "icon more");
    b.type = "button";
    b.title = "More actions";
    b.innerHTML = ic("more", 14);
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      clearEdits();
      select(path);
      render();
      const r = b.getBoundingClientRect();
      menuFor(path, r.left, r.bottom + 2);
    });
    return b;
  }

  function makeInput(
    st: { text: string; busy: boolean },
    placeholder: string,
    commit: () => void,
    alive: () => boolean,
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "tree-input";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = placeholder;
    input.value = st.text;
    input.addEventListener("input", () => {
      st.text = input.value;
      input.classList.remove("bad");
    });
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        commit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        cancelEdit();
      }
    });
    input.addEventListener("click", (ev) => ev.stopPropagation());
    // Clicking elsewhere cancels, after a short delay so that click still lands where it was aimed.
    input.onblur = () => {
      window.setTimeout(() => {
        if (st.busy || !alive() || document.activeElement === input) return;
        cancelEdit();
      }, 300);
    };
    return input;
  }

  function createRow(depth: number): HTMLElement {
    const c = creating as Creating;
    const row = el("div", "row creating");
    row.style.setProperty("--depth", String(depth));
    row.style.paddingLeft = `${8 + depth * INDENT}px`;
    const chev = el("span", "chev none");
    const ico = el("span", `ico ${c.kind}`);
    ico.innerHTML = ic(c.kind === "dir" ? "folder" : "file", 15);
    row.append(
      chev,
      ico,
      makeInput(c, c.kind === "dir" ? "Folder name" : "File name", () => void commitCreate(), () => creating === c),
    );
    return row;
  }

  function entryRow(c: TNode, depth: number): HTMLElement {
    const dir = c.entry?.kind === "dir";
    const openable = dir || c.entry?.text === true || IMAGE.test(c.path);
    const row = el("div", "row");
    row.dataset.path = c.path;
    row.style.setProperty("--depth", String(depth));
    row.style.paddingLeft = `${8 + depth * INDENT}px`;
    if (c.path === host.current()) row.classList.add("active");
    if (c.path === selected) row.classList.add("selected");
    if (!openable) row.classList.add("binary");

    const chev = el("span", dir ? "chev" : "chev none");
    if (dir) {
      chev.innerHTML = ic("chevron", 12);
      if (!collapsed.has(c.path)) chev.classList.add("open");
    }
    const ico = el("span", `ico ${dir ? "dir" : "file"}`);
    ico.innerHTML = ic(dir ? "folder" : "file", 15);
    row.append(chev, ico);

    if (renaming && renaming.path === c.path) {
      const r = renaming;
      row.classList.add("creating");
      row.append(makeInput(r, "Name", () => void commitRename(), () => renaming === r));
    } else {
      row.draggable = true;
      row.append(el("span", "label", c.name + (host.isDirty(c.path) ? " ●" : "")));
      row.append(moreButton(c.path));
    }

    row.addEventListener("click", () => {
      if (renaming && renaming.path === c.path) return;
      clearEdits();
      select(c.path);
      if (dir) {
        if (!collapsed.delete(c.path)) collapsed.add(c.path);
        render();
      } else if (openable) {
        host.open(c.path); // opening re-renders the tree
        render();
      } else {
        render();
      }
    });
    return row;
  }

  function rootRow(): HTMLElement {
    const row = el("div", "row root" + (selected === "" ? " selected" : ""));
    row.dataset.path = "";
    const ico = el("span", "ico dir");
    ico.innerHTML = ic("folder", 15);
    row.append(ico, el("span", "label", host.projectName() || "Project"), moreButton(""));
    row.addEventListener("click", () => {
      clearEdits();
      select("");
      render();
    });
    return row;
  }

  function render(): void {
    const stale = treeEl.querySelector<HTMLInputElement>(".tree-input");
    if (stale) stale.onblur = null; // removing it is not "clicking away"
    treeEl.replaceChildren();

    const list = host.entries();
    const all = new Set(list.map((e) => e.path));
    const root = buildTree(list.filter((e) => !host.hidden(e.path, all)));

    treeEl.append(rootRow());

    const draw = (node: TNode, depth: number) => {
      const here = creating && creating.parent === node.path ? creating : null;
      let placed = !here;
      const place = () => {
        if (!placed) {
          treeEl.append(createRow(depth));
          placed = true;
        }
      };
      // A new folder goes among the folders, a new file after them.
      if (here && here.kind === "dir") place();
      for (const c of node.children) {
        if (here && here.kind === "file" && c.entry?.kind !== "dir") place();
        treeEl.append(entryRow(c, depth));
        if (c.entry?.kind === "dir" && !collapsed.has(c.path)) draw(c, depth + 1);
      }
      place();
    };
    draw(root, 0);

    focusInput();
  }

  function focusInput() {
    const input = treeEl.querySelector<HTMLInputElement>(".tree-input");
    if (!input) return;
    const go = () => {
      input.focus();
      const v = input.value;
      if (renaming) {
        const dot = renaming.dir ? -1 : v.lastIndexOf(".");
        input.setSelectionRange(0, dot > 0 ? dot : v.length); // the name, not the extension
      } else {
        input.setSelectionRange(v.length, v.length);
      }
    };
    go();
    requestAnimationFrame(() => {
      if (document.activeElement !== input && input.isConnected) go();
    });
    input.scrollIntoView({ block: "nearest" });
  }

  // ----- creating -----

  function startCreate(kind: Kind, parent?: string) {
    host.showTree();
    clearEdits();
    let p = parent ?? focusDir;
    if (p && !isDir(p)) p = "";
    expandTo(p + "/x");
    collapsed.delete(p);
    creating = { kind, parent: p, text: "", busy: false };
    render();
  }

  function cancelEdit() {
    clearEdits();
    render();
  }

  function flag(msg: string) {
    host.status(msg, true);
    const input = treeEl.querySelector<HTMLInputElement>(".tree-input");
    input?.classList.add("bad");
    input?.focus();
  }

  async function commitCreate() {
    const c = creating;
    if (!c || c.busy) return;
    const name = c.text.trim().replace(/^\/+|\/+$/g, "");
    if (!name) {
      cancelEdit();
      return;
    }
    const rel = c.parent ? `${c.parent}/${name}` : name;
    if (exists(rel)) {
      flag(`"${rel}" already exists.`);
      return;
    }
    c.busy = true;
    try {
      await host.create(c.kind, rel);
      creating = null;
      expandTo(rel);
      if (c.kind === "dir") {
        collapsed.delete(rel);
        select(rel);
      }
      await host.refresh();
      if (c.kind === "file") host.open(rel);
      else render();
    } catch (e) {
      c.busy = false;
      flag(msgOf(e));
    }
  }

  // ----- renaming and moving -----

  /** Keep folders that were collapsed collapsed under their new name. */
  function carryCollapsed(from: string, to: string) {
    for (const k of [...collapsed]) {
      if (within(k, from)) {
        collapsed.delete(k);
        collapsed.add(to + k.slice(from.length));
      }
    }
  }

  function startRename(path: string) {
    if (!path || !host.entries().some((e) => e.path === path)) return;
    host.showTree();
    clearEdits();
    expandTo(path);
    select(path);
    renaming = {
      path,
      dir: isDir(path),
      text: path.slice(path.lastIndexOf("/") + 1),
      busy: false,
    };
    render();
  }

  async function commitRename() {
    const r = renaming;
    if (!r || r.busy) return;
    const name = r.text.trim().replace(/^\/+|\/+$/g, "");
    const from = r.path;
    const parent = dirOf(from);
    const to = parent ? `${parent}/${name}` : name;
    if (!name || to === from) {
      cancelEdit();
      return;
    }
    if (exists(to) && to.toLowerCase() !== from.toLowerCase()) {
      flag(`"${to}" already exists.`);
      return;
    }
    r.busy = true;
    try {
      await host.rename(from, to);
      renaming = null;
      carryCollapsed(from, to);
      expandTo(to);
      select(to);
      render();
    } catch (e) {
      r.busy = false;
      flag(msgOf(e));
    }
  }

  async function doMove(from: string, to: string) {
    if (exists(to)) {
      host.status(`"${to}" already exists.`, true);
      return;
    }
    try {
      await host.rename(from, to);
      carryCollapsed(from, to);
      expandTo(to);
      select(to);
      render();
    } catch (e) {
      host.status(msgOf(e), true);
    }
  }

  // ----- other actions -----

  async function doRemove(path: string) {
    try {
      if (!(await host.remove(path))) return;
      if (focusDir && within(focusDir, path)) focusDir = "";
      if (selected !== null && within(selected, path)) selected = null;
      render();
    } catch (e) {
      host.status(msgOf(e), true);
    }
  }

  async function doDuplicate(path: string) {
    try {
      const copy = await host.duplicate(path);
      if (copy) {
        expandTo(copy);
        select(copy);
        render();
      }
    } catch (e) {
      host.status(msgOf(e), true);
    }
  }

  function toggleAll() {
    const dirs = host.entries().filter((e) => e.kind === "dir").map((e) => e.path);
    if (dirs.length === 0) return;
    if (dirs.every((d) => collapsed.has(d))) collapsed.clear();
    else dirs.forEach((d) => collapsed.add(d));
    render();
  }

  function menuFor(path: string, x: number, y: number) {
    const root = path === "";
    const dir = isDir(path);
    const where = dir ? path : dirOf(path);
    const entry = host.entries().find((e) => e.path === path);
    const items: MenuItem[] = [];
    if (!dir && entry && (entry.text || IMAGE.test(path))) items.push(["Open", "", () => host.open(path)], "-");
    items.push(
      ["New file", "", () => startCreate("file", where)],
      ["New folder", "", () => startCreate("dir", where)],
      ["Upload file…", "", () => host.upload(where)],
    );
    if (!root) {
      items.push(
        "-",
        ["Rename", "F2", () => startRename(path)],
        ["Duplicate", "", () => void doDuplicate(path)],
        ["Delete", "Del", () => void doRemove(path)],
      );
    }
    showMenu(x, y, items);
  }

  // ----- dragging files into folders -----

  const canMove = (from: string, dir: string) => dir !== dirOf(from) && !within(dir, from);

  /** The folder a drop at `target` would land in; null if dropping there makes no sense. */
  function dropDirAt(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) return "";
    const row = target.closest<HTMLElement>(".row");
    if (!row) return ""; // empty space: the top level
    if (row.classList.contains("creating")) return null;
    if (row.classList.contains("root")) return "";
    const p = row.dataset.path ?? "";
    return isDir(p) ? p : dirOf(p); // dropping on a file means its folder
  }

  function clearDrop() {
    treeEl.classList.remove("drop-root");
    treeEl.querySelectorAll(".row.drop").forEach((r) => r.classList.remove("drop"));
  }

  function markDrop(dir: string) {
    clearDrop();
    if (dir === "") {
      treeEl.classList.add("drop-root");
      return;
    }
    for (const r of treeEl.querySelectorAll<HTMLElement>(".row")) {
      if (r.dataset.path === dir) r.classList.add("drop");
    }
  }

  treeEl.addEventListener("dragstart", (ev) => {
    const row = (ev.target as HTMLElement).closest?.<HTMLElement>(".row");
    const path = row?.dataset.path;
    if (!row || !path || row.classList.contains("creating") || !ev.dataTransfer) {
      ev.preventDefault();
      return;
    }
    dragPath = path;
    ev.dataTransfer.setData(DRAG_TYPE, path);
    ev.dataTransfer.effectAllowed = "move";
  });

  treeEl.addEventListener("dragover", (ev) => {
    const dt = ev.dataTransfer;
    if (!dt) return;
    const internal = dragPath !== null && dt.types.includes(DRAG_TYPE);
    const external = dt.types.includes("Files");
    if (!internal && !external) return;
    const dir = dropDirAt(ev.target);
    if (dir === null || (internal && !canMove(dragPath as string, dir))) {
      clearDrop();
      return; // no preventDefault: the drop is refused
    }
    ev.preventDefault();
    dt.dropEffect = internal ? "move" : "copy";
    markDrop(dir);
  });

  treeEl.addEventListener("dragleave", (ev) => {
    if (!treeEl.contains(ev.relatedTarget as Node | null)) clearDrop();
  });

  treeEl.addEventListener("dragend", () => {
    dragPath = null;
    clearDrop();
  });

  treeEl.addEventListener("drop", (ev) => {
    const dt = ev.dataTransfer;
    if (!dt) return;
    const dir = dropDirAt(ev.target);
    clearDrop();
    if (dir === null) return;
    if (dragPath !== null && dt.types.includes(DRAG_TYPE)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const from = dragPath;
      dragPath = null;
      if (!canMove(from, dir)) return;
      const name = from.slice(from.lastIndexOf("/") + 1);
      void doMove(from, dir ? `${dir}/${name}` : name);
    } else if (dt.files.length) {
      ev.preventDefault();
      ev.stopImmediatePropagation(); // so the editor's top-level upload handler doesn't also run
      host.uploadFiles(dt.files, dir);
    }
  });

  // ----- wiring -----

  treeEl.addEventListener("contextmenu", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".row");
    if (row?.classList.contains("creating")) return;
    ev.preventDefault();
    const path = row?.dataset.path ?? "";
    clearEdits();
    select(path);
    render();
    treeEl.focus();
    menuFor(path, ev.clientX, ev.clientY);
  });

  // Clicking empty space means "the top level" for the next new file.
  treeEl.addEventListener("click", (ev) => {
    if (ev.target === treeEl) {
      clearEdits();
      selected = null;
      focusDir = "";
      render();
    }
  });

  treeEl.addEventListener("keydown", (ev) => {
    if (ev.target instanceof HTMLInputElement) return;
    if (ev.key === "Delete" && selected) {
      ev.preventDefault();
      void doRemove(selected);
    }
  });

  // F2 renames the selected item (or the open file) from anywhere in the editor.
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "F2" || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    if ((document.getElementById("app") as HTMLElement).hidden) return;
    const t = ev.target as HTMLElement | null;
    if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
    if (document.querySelector(".overlay, #settings-overlay:not([hidden])")) return;
    const target = selected || host.current();
    if (!target) return;
    ev.preventDefault();
    startRename(target);
  });

  titleBtn.addEventListener("click", toggleAll);
  closeBtn.addEventListener("click", () => host.closeSidebar());
  plusBtn.addEventListener("click", () =>
    showPopup(plusBtn, (box, close) =>
      popupItems(box, close, [
        ["New file", () => startCreate("file")],
        ["New folder", () => startCreate("dir")],
        ["Upload file", () => host.upload(focusDir)],
      ]),
    ),
  );
  sortBtn.addEventListener("click", () =>
    showPopup(sortBtn, (box, close) =>
      popupItems(
        box,
        close,
        SORTS.map(([m, label]): [string, () => void] => [
          `${sortMode === m ? "✓" : "\u00a0\u00a0"}  ${label}`,
          () => {
            sortMode = m;
            try {
              localStorage.setItem(SORT_KEY, m);
            } catch {
              /* ignore */
            }
            render();
          },
        ]),
      ),
    ),
  );

  return {
    render,
    startCreate,
    startRename,
    toggleAll,
    reveal(path: string) {
      expandTo(path);
      select(path);
    },
    focusDir: () => focusDir,
    reset() {
      collapsed.clear();
      clearEdits();
      selected = null;
      focusDir = "";
    },
  };
}
