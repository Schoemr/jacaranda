import * as api from "./api";
import type { Change, Commit } from "./api";
import "./history.css";

export interface HistoryHooks {
  /** Save every unsaved editor buffer to disk. */
  saveAll(): Promise<void>;
  /** Files on disk were replaced. `null` means the whole project. */
  onRestored(paths: string[] | null): Promise<void>;
}

const WORKING = "working";

const dateFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const when = (c: Commit) => dateFmt.format(new Date(c.date));

export function initHistory(hooks: HistoryHooks): void {
  const panel = document.createElement("aside");
  panel.id = "history";
  panel.hidden = true;
  panel.innerHTML = `
    <header class="h-head">
      <strong>History</strong>
      <button class="icon" id="h-close" title="Close (Esc)">✕</button>
    </header>
    <div class="h-commit">
      <input id="h-msg" type="text" maxlength="200"
             placeholder="Describe this version, e.g. Finished chapter 2" />
      <button id="h-commit" class="primary">Commit</button>
    </div>
    <div id="h-changes" class="h-muted"></div>
    <div id="h-note" class="h-muted"></div>
    <div id="h-list"></div>
    <section id="h-detail" hidden>
      <div class="h-detail-head">
        <strong id="h-title"></strong>
        <span id="h-actions"></span>
      </div>
      <div id="h-files"></div>
      <div id="h-patch"></div>
    </section>
  `;
  document.body.append(panel);

  const q = <T extends HTMLElement>(sel: string) => panel.querySelector(sel) as T;
  const input = q<HTMLInputElement>("#h-msg");
  const commitBtn = q<HTMLButtonElement>("#h-commit");
  const changesEl = q("#h-changes");
  const noteEl = q("#h-note");
  const listEl = q("#h-list");
  const detailEl = q("#h-detail");
  const titleEl = q("#h-title");
  const actionsEl = q("#h-actions");
  const filesEl = q("#h-files");
  const patchEl = q("#h-patch");

  // The History icon button is part of the page header.
  const openBtn = document.getElementById("open-history") as HTMLButtonElement;

  let commits: Commit[] = [];
  let changes: Change[] = [];
  let selected: string | null = null;
  let busy = false;

  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

  function note(msg: string, isError = false) {
    noteEl.textContent = msg;
    noteEl.classList.toggle("error", isError);
  }

  const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

  function setBusy(b: boolean) {
    busy = b;
    panel.querySelectorAll("button").forEach((el) => {
      (el as HTMLButtonElement).disabled = b;
    });
  }

  // ----- list -----

  function row(id: string, title: string, meta: string, working: boolean): HTMLElement {
    const el = document.createElement("div");
    el.className = "h-row" + (working ? " working" : "") + (id === selected ? " active" : "");
    const t = document.createElement("span");
    t.className = "h-row-title";
    t.textContent = title;
    const m = document.createElement("span");
    m.className = "h-row-meta";
    m.textContent = meta;
    el.append(t, m);
    el.addEventListener("click", () => void select(id === selected ? null : id));
    return el;
  }

  function renderList() {
    listEl.replaceChildren();
    if (changes.length > 0) {
      listEl.append(row(WORKING, "Uncommitted changes", plural(changes.length, "file"), true));
    }
    for (const c of commits) {
      listEl.append(row(c.hash, c.subject, `${c.short} · ${new Date(c.date).toLocaleString()}`, false));
    }
    if (commits.length === 0 && changes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "h-muted h-empty";
      empty.textContent = "No versions yet. Write a message above and press Commit.";
      listEl.append(empty);
    }
  }

  // ----- detail -----

  function renderPatch(text: string, truncated: boolean) {
    if (text.trim() === "") {
      patchEl.textContent = "No text changes.";
      return;
    }
    const frag = document.createDocumentFragment();
    for (const line of text.split("\n")) {
      const div = document.createElement("div");
      div.textContent = line === "" ? " " : line;
      if (/^(diff |index |\+\+\+|---)/.test(line)) div.className = "meta";
      else if (line.startsWith("@@")) div.className = "hunk";
      else if (line.startsWith("+")) div.className = "add";
      else if (line.startsWith("-")) div.className = "del";
      frag.append(div);
    }
    if (truncated) {
      const div = document.createElement("div");
      div.className = "meta";
      div.textContent = "… diff truncated …";
      frag.append(div);
    }
    patchEl.replaceChildren(frag);
  }

  function actionButton(text: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.textContent = text;
    b.title = title;
    b.addEventListener("click", onClick);
    return b;
  }

  async function select(id: string | null) {
    selected = id;
    renderList();
    if (id === null) {
      detailEl.hidden = true;
      return;
    }
    detailEl.hidden = false;
    patchEl.textContent = "Loading…";
    filesEl.replaceChildren();
    actionsEl.replaceChildren();

    const commit = commits.find((c) => c.hash === id) ?? null;
    titleEl.textContent = commit ? commit.subject : "Uncommitted changes";

    try {
      const d = id === WORKING ? await api.gitDiff() : await api.gitShow(id);
      if (selected !== id) return; // another row was clicked meanwhile

      if (commit) {
        actionsEl.append(
          actionButton("Restore project to this version", "Replace all files with this version", () =>
            void restoreProject(commit),
          ),
        );
      }

      for (const f of d.files) {
        const r = document.createElement("div");
        r.className = "h-file";
        const badge = document.createElement("span");
        badge.className = `badge ${f.status}`;
        badge.textContent = f.status === "added" ? "A" : f.status === "deleted" ? "D" : "M";
        const name = document.createElement("span");
        name.className = "h-file-name";
        name.textContent = f.path;
        r.append(badge, name);
        if (commit && f.status !== "deleted") {
          r.append(
            actionButton("Restore file", `Restore ${f.path} as of this version`, () =>
              void restoreFile(commit, f.path),
            ),
          );
        }
        filesEl.append(r);
      }
      renderPatch(d.patch, d.truncated);
    } catch (e) {
      patchEl.textContent = "";
      note(messageOf(e), true);
    }
  }

  // ----- actions -----

  async function refresh() {
    [changes, commits] = await Promise.all([api.gitStatus(), api.gitLog()]);
    changesEl.textContent =
      changes.length === 0 ? "No uncommitted changes." : `${plural(changes.length, "uncommitted change")}.`;
    const valid =
      selected === WORKING
        ? changes.length > 0
        : selected !== null && commits.some((c) => c.hash === selected);
    await select(valid ? selected : null);
  }

  /** Run `task`, then reload the lists. Errors show in the panel. */
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } catch (e) {
      note(messageOf(e), true);
    }
    try {
      await refresh();
    } catch (e) {
      note(messageOf(e), true);
    }
    setBusy(false);
  }

  async function doCommit() {
    const msg = input.value.trim();
    if (!msg) {
      note("Write a short message first.", true);
      input.focus();
      return;
    }
    await run(async () => {
      await hooks.saveAll();
      const c = await api.gitCommit(msg);
      input.value = "";
      selected = c.hash;
      note(`Committed ${c.short}.`);
    });
  }

  async function restoreProject(c: Commit) {
    const ok = confirm(
      `Restore the whole project to "${c.subject}" (${c.short})?\n\n` +
        "Your current changes are committed first, so nothing is lost.",
    );
    if (!ok) return;
    await run(async () => {
      await hooks.saveAll();
      await api.gitRestore(c.hash);
      await hooks.onRestored(null);
      selected = null;
      note(`Restored the project to ${c.short}.`);
    });
  }

  async function restoreFile(c: Commit, path: string) {
    const ok = confirm(
      `Restore ${path} as of "${c.subject}" (${c.short})?\n\n` +
        "Your current changes are committed first, so nothing is lost. " +
        "The restored file will show up as an uncommitted change.",
    );
    if (!ok) return;
    await run(async () => {
      await hooks.saveAll();
      await api.gitRestore(c.hash, path);
      await hooks.onRestored([path]);
      note(`Restored ${path} from ${c.short}. Commit when you're happy with it.`);
    });
  }

  // ----- open / close -----

  async function open() {
    panel.hidden = false;
    note("");
    await run(() => hooks.saveAll()); // so "uncommitted changes" matches the editor
    input.focus();
  }

  const close = () => {
    panel.hidden = true;
  };

  openBtn.addEventListener("click", () => void (panel.hidden ? open() : close()));
  q("#h-close").addEventListener("click", close);
  commitBtn.addEventListener("click", () => void doCommit());
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") void doCommit();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !panel.hidden) close();
  });
}
