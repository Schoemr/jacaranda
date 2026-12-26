import * as api from "./api";
import type { ProjectInfo, Tag, User } from "./api";
import { ic, logo } from "./icons";
import { el, popupItems, showDialog, showPopup } from "./ui";
import { openTemplates } from "./templates-ui";
export interface ProjectsCtx {
  user: User;
  onOpen(id: string): void;
  onLogout(): void;
  onUser(u: User): void;
}

const PRESETS = [
  "#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899", "#6b7280",
];
const HEX6 = /^#[0-9a-f]{6}$/i;

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const when = (secs: number) => fmt.format(new Date(secs * 1000));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function btn(cls: string, text?: string): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

function iconBtn(icon: string, title: string, cls = "tool"): HTMLButtonElement {
  const b = btn(cls);
  b.innerHTML = ic(icon);
  b.title = title;
  return b;
}

/** A small dialog asking for one line of text. Resolves to null if cancelled. */
function askText(title: string, label: string, initial: string, ok: string, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    showDialog(
      title,
      (body, close) => {
        const input = el("input");
        input.type = "text";
        input.value = initial;
        input.maxLength = max;
        const row = el("label", "dlg-field");
        row.append(el("span", undefined, label), input);
        const okBtn = btn("primary", ok);
        const cancel = btn("", "Cancel");
        const actions = el("div", "dlg-actions");
        actions.append(cancel, okBtn);
        const go = () => {
          const v = input.value.trim();
          if (!v) return input.focus();
          finish(v);
          close();
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") go();
        });
        okBtn.addEventListener("click", go);
        cancel.addEventListener("click", close);
        body.append(row, actions);
        window.setTimeout(() => input.select(), 0);
      },
      { width: 420, onClose: () => finish(null) },
    );
  });
}

export async function renderProjects(host: HTMLElement, ctx: ProjectsCtx): Promise<void> {
  let user = ctx.user;
  let projects: ProjectInfo[] = [];
  let tags: Tag[] = [];
  let filterTag: string | null = null;
  let query = "";
  let sortKey: "name" | "modified" = "modified";
  let sortDir: 1 | -1 = -1;

  host.replaceChildren();
  const wrap = el("div", "pp");
  const side = el("aside", "pp-side");
  const main = el("main", "pp-main");
  wrap.append(side, main);
  host.append(wrap);

  // ---------- main area (built once) ----------

  const title = el("h1", "pp-title", "All projects");
  const newBtn = btn("primary", "New project");
  const top = el("div", "pp-top");
  const tplBtn = btn("", "Templates");
  const topActions = el("div", "pp-top-actions");
  topActions.append(tplBtn, newBtn);
  top.append(title, topActions);
  tplBtn.addEventListener("click", () => openTemplates((id) => ctx.onOpen(id)));

  const searchWrap = el("div", "pp-search");
  const searchIcon = el("span", "pp-search-icon");
  searchIcon.innerHTML = ic("search");
  const search = el("input");
  search.type = "search";
  search.placeholder = "Search projects";
  search.maxLength = 100;
  search.autocomplete = "off";
  searchWrap.append(searchIcon, search);

  const head = el("div", "pp-row pp-head");
  const nameSort = btn("pp-sort", "Title");
  const modSort = btn("pp-sort", "Last modified");
  const nameArrow = el("span", "pp-arrow");
  const modArrow = el("span", "pp-arrow");
  nameArrow.innerHTML = ic("arrow", 14);
  modArrow.innerHTML = ic("arrow", 14);
  nameSort.append(nameArrow);
  modSort.append(modArrow);
  head.append(nameSort, modSort, el("span"));

  const rowsEl = el("div", "pp-rows");
  const errEl = el("div", "pp-error");
  errEl.setAttribute("role", "alert");
  main.append(top, searchWrap, head, errEl, rowsEl);

  function updateHead() {
    for (const [arrow, key] of [[nameArrow, "name"], [modArrow, "modified"]] as const) {
      arrow.classList.toggle("off", sortKey !== key);
      arrow.classList.toggle("asc", sortKey === key && sortDir === 1);
    }
  }

  function setSort(key: "name" | "modified") {
    if (sortKey === key) sortDir = sortDir === 1 ? -1 : 1;
    else {
      sortKey = key;
      sortDir = key === "name" ? 1 : -1;
    }
    updateHead();
    drawRows();
  }
  nameSort.addEventListener("click", () => setSort("name"));
  modSort.addEventListener("click", () => setSort("modified"));

  const showError = (e: unknown) => {
    errEl.textContent = msg(e);
  };

  // ---------- project rows ----------

  function tagChip(t: Tag): HTMLElement {
    const chip = el("span", "pp-chip");
    const dot = el("span", "pp-dot");
    dot.style.background = t.color;
    chip.append(dot, document.createTextNode(t.name));
    return chip;
  }

  function projectRow(p: ProjectInfo): HTMLElement {
    const r = el("div", "pp-row");

    const open = btn("pp-name", p.name);
    open.title = "Open project";
    open.addEventListener("click", () => ctx.onOpen(p.id));
    const chips = el("span", "pp-chips");
    for (const id of p.tags) {
      const t = tags.find((x) => x.id === id);
      if (t) chips.append(tagChip(t));
    }
    const nameCell = el("div", "pp-namecell");
    nameCell.append(open, chips);

    const actions = el("div", "pp-actions");
    const tagBtn = iconBtn("tag", "Tags");
    const editBtn = iconBtn("edit", "Rename");
    const delBtn = iconBtn("trash", "Delete");
    actions.append(tagBtn, editBtn, delBtn);

    tagBtn.addEventListener("click", () =>
      showPopup(tagBtn, (box) => {
        if (tags.length === 0) {
          box.append(el("div", "popup-title", "No tags yet. Create one in the sidebar."));
          return;
        }
        box.append(el("div", "popup-title", "Tags"));
        for (const t of tags) {
          const lab = el("label", "pp-tagopt");
          const cb = el("input");
          cb.type = "checkbox";
          cb.checked = p.tags.includes(t.id);
          cb.addEventListener("change", async () => {
            const next = cb.checked ? [...p.tags, t.id] : p.tags.filter((x) => x !== t.id);
            try {
              await api.setProjectTags(p.id, next);
              p.tags = next;
              drawRows();
            } catch (e) {
              cb.checked = !cb.checked;
              showError(e);
            }
          });
          lab.append(cb, tagChip(t));
          box.append(lab);
        }
      }),
    );

    editBtn.addEventListener("click", async () => {
      const name = await askText("Rename project", "Project name", p.name, "Rename", 100);
      if (!name || name === p.name) return;
      try {
        await api.renameProject(p.id, name);
        p.name = name;
        drawRows();
      } catch (e) {
        showError(e);
      }
    });

    delBtn.addEventListener("click", async () => {
      if (!confirm(`Delete "${p.name}"?\n\nAll of its files and history are removed. This cannot be undone.`)) return;
      try {
        await api.deleteProject(p.id);
        projects = projects.filter((x) => x.id !== p.id);
        drawRows();
      } catch (e) {
        showError(e);
      }
    });

    r.append(nameCell, el("div", "pp-mod", when(p.modified_at)), actions);
    return r;
  }

  function drawRows() {
    errEl.textContent = "";
    const q = query.trim().toLowerCase();
    const list = projects
      .filter((p) => (!filterTag || p.tags.includes(filterTag)) && (!q || p.name.toLowerCase().includes(q)))
      .sort((a, b) =>
        sortKey === "name"
          ? sortDir * a.name.localeCompare(b.name)
          : sortDir * (a.modified_at - b.modified_at),
      );
    rowsEl.replaceChildren();
    if (list.length === 0) {
      rowsEl.append(
        el(
          "div",
          "pp-empty",
          projects.length === 0 ? "No projects yet. Create one with New project." : "No projects match.",
        ),
      );
      return;
    }
    for (const p of list) rowsEl.append(projectRow(p));
  }

  search.addEventListener("input", () => {
    query = search.value;
    drawRows();
  });

  newBtn.addEventListener("click", async () => {
    const name = await askText("New project", "Project name", "Untitled project", "Create", 100);
    if (!name) return;
    try {
      const p = await api.createProject(name);
      ctx.onOpen(p.id);
    } catch (e) {
      showError(e);
    }
  });

  // ---------- sidebar ----------

  async function tagDialog(existing: Tag | null): Promise<void> {
    showDialog(
      existing ? "Edit tag" : "New tag",
      (body, close) => {
        let color = existing?.color ?? PRESETS[7];
        const name = el("input");
        name.type = "text";
        name.maxLength = 40;
        name.value = existing?.name ?? "";
        name.placeholder = "Tag name";
        const nameRow = el("label", "dlg-field");
        nameRow.append(el("span", undefined, "Name"), name);

        const swatches = el("div", "pp-swatches");
        const custom = el("div", "pp-custom");
        const picker = el("input");
        picker.type = "color";
        const hex = el("input");
        hex.type = "text";
        hex.maxLength = 7;
        hex.placeholder = "#8b5cf6";
        custom.append(picker, hex);
        custom.hidden = !existing || PRESETS.includes(existing.color);

        const buttons: [HTMLButtonElement, string][] = [];
        const paint = () => {
          for (const [b, c] of buttons) b.classList.toggle("on", c.toLowerCase() === color.toLowerCase());
          picker.value = color;
          hex.value = color;
          hex.classList.remove("bad");
        };
        for (const c of PRESETS) {
          const b = btn("pp-swatch");
          b.style.background = c;
          b.title = c;
          b.addEventListener("click", () => {
            color = c;
            paint();
          });
          buttons.push([b, c]);
          swatches.append(b);
        }
        const more = btn("pp-swatch plus");
        more.innerHTML = ic("plus", 14);
        more.title = "Custom colour";
        more.addEventListener("click", () => {
          custom.hidden = !custom.hidden;
        });
        swatches.append(more);

        picker.addEventListener("input", () => {
          color = picker.value;
          paint();
        });
        hex.addEventListener("input", () => {
          const v = hex.value.trim();
          if (HEX6.test(v)) {
            color = v.toLowerCase();
            picker.value = color;
            for (const [b, c] of buttons) b.classList.toggle("on", c === color);
            hex.classList.remove("bad");
          } else {
            hex.classList.add("bad");
          }
        });

        const note = el("div", "dlg-note");
        const save = btn("primary", existing ? "Save" : "Create tag");
        const cancel = btn("", "Cancel");
        const actions = el("div", "dlg-actions");
        actions.append(cancel, save);
        save.addEventListener("click", async () => {
          const n = name.value.trim();
          if (!n) {
            note.textContent = "Enter a name.";
            note.classList.add("bad");
            return;
          }
          save.disabled = true;
          try {
            if (existing) await api.updateTag(existing.id, n, color);
            else await api.createTag(n, color);
            close();
            await reload();
          } catch (e) {
            note.textContent = msg(e);
            note.classList.add("bad");
            save.disabled = false;
          }
        });
        cancel.addEventListener("click", close);

        paint();
        body.append(nameRow, el("div", "dlg-hint", "Colour"), swatches, custom, note, actions);
      },
      { width: 400 },
    );
  }

  function drawSide() {
    const sidebarTop = el("div", "pp-side-top");
    const brand = el("div", "pp-brand");
    brand.innerHTML = logo(30);
    brand.append(el("span", undefined, "Jacaranda"));

    const all = btn("pp-all" + (filterTag === null ? " active" : ""), "All projects");
    all.addEventListener("click", () => {
      filterTag = null;
      title.textContent = "All projects";
      drawSide();
      drawRows();
    });

    const tagHead = el("div", "pp-tags-head");
    tagHead.append(el("span", undefined, "Tags"));
    const plus = iconBtn("plus", "New tag");
    plus.addEventListener("click", () => void tagDialog(null));
    tagHead.append(plus);

    const tagList = el("div", "pp-tags");
    for (const t of tags) {
      const item = el("div", "pp-tag" + (filterTag === t.id ? " active" : ""));
      const pick = btn("pp-tag-btn");
      const dot = el("span", "pp-dot");
      dot.style.background = t.color;
      pick.append(dot, document.createTextNode(t.name));
      pick.addEventListener("click", () => {
        filterTag = t.id;
        title.textContent = t.name;
        drawSide();
        drawRows();
      });
      const menu = iconBtn("more", "Tag options");
      menu.addEventListener("click", (ev) => {
        ev.stopPropagation();
        showPopup(menu, (box, close) =>
          popupItems(box, close, [
            ["Edit tag", () => void tagDialog(t)],
            [
              "Delete tag",
              async () => {
                if (!confirm(`Delete the tag "${t.name}"? Projects keep their files.`)) return;
                try {
                  await api.deleteTag(t.id);
                  if (filterTag === t.id) {
                    filterTag = null;
                    title.textContent = "All projects";
                  }
                  await reload();
                } catch (e) {
                  showError(e);
                }
              },
            ],
          ]),
        );
      });
      item.append(pick, menu);
      tagList.append(item);
    }

    sidebarTop.append(brand, all, tagHead, tagList);

    // ----- account block at the bottom -----
    const acct = btn("pp-account");
    const avatar = el("span", "pp-avatar");
    avatar.innerHTML = ic("user", 18);
    const nameEl = el("span", "pp-acct-name", user.name);
    const dots = el("span", "pp-acct-more");
    dots.innerHTML = ic("more");
    acct.append(avatar, nameEl, dots);
    acct.addEventListener("click", () =>
      showPopup(acct, (box, close) => {
        box.classList.add("pp-acct-menu");
        box.append(el("div", "pp-acct-email", user.email));
        popupItems(box, close, [
          ["Account settings", accountDialog],
          ["Log out", ctx.onLogout],
        ]);
        // The block sits at the bottom of the screen, so open the menu upwards.
        requestAnimationFrame(() => {
          const r = acct.getBoundingClientRect();
          box.style.top = `${Math.max(4, r.top - box.offsetHeight - 6)}px`;
          box.style.minWidth = `${Math.max(200, r.width)}px`;
        });
      }),
    );

    side.replaceChildren(sidebarTop, acct);
  }

  function accountDialog() {
    showDialog(
      "Account settings",
      (body, close) => {
        // ----- name -----
        const name = el("input");
        name.type = "text";
        name.maxLength = 60;
        name.value = user.name;
        const nameRow = el("label", "dlg-field");
        nameRow.append(el("span", undefined, "Name"), name);
        const nameNote = el("div", "dlg-note");
        const saveName = btn("primary", "Save name");
        saveName.addEventListener("click", async () => {
          const n = name.value.trim();
          if (!n) {
            nameNote.textContent = "Enter a name.";
            nameNote.classList.add("bad");
            return;
          }
          try {
            user = await api.updateName(n);
            ctx.onUser(user);
            drawSide();
            nameNote.textContent = "Saved.";
            nameNote.classList.remove("bad");
          } catch (e) {
            nameNote.textContent = msg(e);
            nameNote.classList.add("bad");
          }
        });

        // ----- password -----
        const mk = (label: string, auto: AutoFill): [HTMLElement, HTMLInputElement] => {
          const i = el("input");
          i.type = "password";
          i.autocomplete = auto;
          i.maxLength = 128;
          const r = el("label", "dlg-field");
          r.append(el("span", undefined, label), i);
          return [r, i];
        };
        const [curRow, cur] = mk("Current password", "current-password");
        const [newRow, next] = mk("New password (at least 10 characters)", "new-password");
        const [conRow, con] = mk("Confirm new password", "new-password");
        const pwNote = el("div", "dlg-note");
        const savePw = btn("primary", "Change password");
        savePw.addEventListener("click", async () => {
          const fail = (m: string) => {
            pwNote.textContent = m;
            pwNote.classList.add("bad");
          };
          if (next.value.length < 10) return fail("Use at least 10 characters.");
          if (next.value !== con.value) return fail("The new passwords don't match.");
          savePw.disabled = true;
          try {
            await api.changePassword(cur.value, next.value);
            cur.value = next.value = con.value = "";
            pwNote.textContent = "Password changed. Your other sessions were signed out.";
            pwNote.classList.remove("bad");
          } catch (e) {
            fail(msg(e));
          } finally {
            savePw.disabled = false;
          }
        });

        const look = btn("", "Theme and editor appearance…");
        look.addEventListener("click", () => {
          close();
          document.getElementById("open-settings")?.click();
        });

        body.append(
          nameRow, saveName, nameNote,
          el("hr"),
          curRow, newRow, conRow, savePw, pwNote,
          el("hr"),
          look,
        );
      },
      { width: 440 },
    );
  }

  // ---------- load ----------

  async function reload() {
    try {
      [projects, tags] = await Promise.all([api.listProjects(), api.listTags()]);
    } catch (e) {
      showError(e);
    }
    drawSide();
    drawRows();
  }

  updateHead();
  drawSide();
  await reload();
}
