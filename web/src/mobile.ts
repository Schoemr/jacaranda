// Small-screen behaviour: Editor/PDF switch and closing the sidebar drawer.
import { getMode, setMode, sideVisible } from "./layout";

const narrow = window.matchMedia("(max-width: 860px)");
const body = document.getElementById("body") as HTMLElement;
const treeEl = document.getElementById("tree") as HTMLElement;
const toggle = document.getElementById("mode-toggle") as HTMLButtonElement;

function label() {
  toggle.textContent = getMode() === "pdf" ? "Editor" : "PDF";
}
toggle.addEventListener("click", () => setMode(getMode() === "pdf" ? "editor" : "pdf"));
new MutationObserver(label).observe(body, { attributes: true, attributeFilter: ["data-mode"] });
label();

/** Close the drawer by pressing the rail icon that is highlighted (keeps the rail in sync). */
function closeDrawer() {
  if (narrow.matches && sideVisible()) {
    document.querySelector<HTMLElement>("#rail .rail-btn.active")?.click();
  }
}

// Opening a file closes the drawer.
treeEl.addEventListener("click", (ev) => {
  if (!narrow.matches) return;
  const target = ev.target as HTMLElement;
  const row = target.closest<HTMLElement>(".row");
  if (!row || target.closest(".more") || row.classList.contains("root") || row.classList.contains("creating")) {
    return;
  }
  if (row.querySelector(".chev:not(.none)")) return; // a folder
  window.setTimeout(closeDrawer, 0);
});

// Tapping the dimmed area closes it too.
body.addEventListener("click", (ev) => {
  if (ev.target === body) closeDrawer();
});
