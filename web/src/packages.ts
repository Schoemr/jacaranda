import * as api from "./api";
import type { PackageCheck } from "./api";
import { el, showDialog } from "./ui";

/** Package sets the user said "Not now" to, so saving doesn't keep asking. */
const declined = new Set<string>();
let open = false;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function btn(text: string, cls = ""): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

/**
 * Ask the server what the project needs that isn't installed, and offer to install it all.
 * `force` (from the File menu) also reports when there is nothing to do.
 */
export async function offerPackages(
  log: string,
  onInstalled: () => void,
  setStatus: (msg: string, isError?: boolean) => void,
  force = false,
): Promise<void> {
  if (open) return;

  let res: PackageCheck;
  try {
    res = await api.checkPackages(log);
  } catch (e) {
    if (force) setStatus(messageOf(e), true);
    return;
  }
  if (!res.supported) {
    if (force) setStatus("Installing packages is only available in the Docker deployment.", true);
    return;
  }

  const unknown = res.missing.filter((m) => m.package === null).map((m) => m.file);
  if (res.packages.length === 0) {
    if (force) {
      if (unknown.length) setStatus(`Not found in TeX Live: ${unknown.join(", ")}`, true);
      else setStatus(res.note ?? "No missing packages found.", res.note !== null);
    }
    return;
  }

  const key = res.packages.join(",");
  if (!force && declined.has(key)) return;

  open = true;
  let done = false;

  showDialog(
    "Install missing packages",
    (body, close) => {
      body.append(
        el(
          "p",
          undefined,
          "This document needs LaTeX packages that the minimal install doesn't include. " +
            "Install them now? Everything the project needs is installed in one go.",
        ),
      );

      const list = el("div", "pkg-list");
      for (const pkg of res.packages) {
        const files = res.missing.filter((m) => m.package === pkg).map((m) => m.file);
        const row = el("div", "pkg-row");
        row.append(el("strong", undefined, pkg), el("span", "pkg-files", files.join(", ")));
        list.append(row);
      }
      body.append(list);
      if (unknown.length) {
        body.append(
          el("p", "pkg-missing", `Not part of TeX Live (check the file name or upload it): ${unknown.join(", ")}`),
        );
      }

      const note = el("div", "dlg-note");
      const out = el("pre", "pkg-out");
      out.hidden = true;
      const cancel = btn("Not now");
      const install = btn("Install", "primary");
      const actions = el("div", "dlg-actions");
      actions.append(cancel, install);

      cancel.addEventListener("click", close);
      install.addEventListener("click", async () => {
        install.disabled = true;
        cancel.disabled = true;
        out.hidden = true;
        note.classList.remove("bad");
        note.textContent = "Installing… this can take a minute or two.";
        try {
          const r = await api.installPackages(res.packages);
          if (r.ok) {
            done = true;
            close();
            setStatus(`Installed ${res.packages.join(", ")}. Recompiling…`);
            onInstalled();
            return;
          }
          note.textContent = "The installation failed.";
          note.classList.add("bad");
          out.textContent = r.output;
          out.hidden = false;
        } catch (e) {
          note.textContent = messageOf(e);
          note.classList.add("bad");
        }
        install.textContent = "Try again";
        install.disabled = false;
        cancel.disabled = false;
      });

      body.append(note, out, actions);
    },
    {
      width: 500,
      onClose: () => {
        open = false;
        if (!done) declined.add(key);
      },
    },
  );
}
