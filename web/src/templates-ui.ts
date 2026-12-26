import * as api from "./api";
import { MORE_SOURCES, TEMPLATES } from "./templates";
import type { Template } from "./templates";
import { el, showDialog } from "./ui";

function link(text: string, url?: string): Node {
  if (!url) return document.createTextNode(text);
  const a = document.createElement("a");
  a.href = url;
  a.textContent = text;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

export function openTemplates(onOpen: (id: string) => void): void {
  showDialog(
    "Templates",
    (body, close) => {
      body.append(
        el("p", "dlg-hint", "Pick a starting point. A new project is created with the template's files."),
      );
      const err = el("div", "dlg-note");
      const grid = el("div", "tpl-grid");

      const card = (t: Template): HTMLElement => {
        const c = el("div", "tpl-card");
        c.append(el("div", "tpl-cat", t.category), el("h3", undefined, t.name), el("p", "tpl-desc", t.description));

        const credit = el("p", "tpl-credit");
        credit.append("By ", link(t.author, t.authorUrl), " · ", t.license);
        if (t.basedOn) credit.append(" · based on ", link(t.basedOn.name, t.basedOn.url));
        if (t.sourceUrl) credit.append(" · ", link("source", t.sourceUrl));
        c.append(credit);
        if (t.note) c.append(el("p", "tpl-note", t.note));

        const use = el("button", "primary", "Use template");
        use.type = "button";
        use.addEventListener("click", async () => {
          use.disabled = true;
          use.textContent = "Creating…";
          err.textContent = "";
          err.classList.remove("bad");
          let id: string | null = null;
          try {
            const p = await api.createProject(t.name);
            id = p.id;
            api.setProject(id);
            for (const [path, text] of Object.entries(t.files)) await api.writeFile(path, text);
            api.setProject(null);
            close();
            onOpen(id);
          } catch (e) {
            api.setProject(null);
            if (id) await api.deleteProject(id).catch(() => undefined);
            err.textContent = e instanceof Error ? e.message : String(e);
            err.classList.add("bad");
            use.disabled = false;
            use.textContent = "Use template";
          }
        });
        c.append(use);
        return c;
      };
      for (const t of TEMPLATES) grid.append(card(t));
      body.append(grid, err);

      body.append(el("h4", "tpl-more-title", "More free templates"));
      const list = el("ul", "tpl-more");
      for (const m of MORE_SOURCES) {
        const li = el("li");
        li.append(link(m.name, m.url), ` — ${m.text}`);
        list.append(li);
      }
      body.append(list);
    },
    { width: 800 },
  );
}
