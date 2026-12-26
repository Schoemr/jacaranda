import "./style.css";
import "./ui.css";
import "./pages.css";
import "./polish.css";
import "./extras.css";
import "./settings"; // applies the saved theme before anything is shown
import * as api from "./api";
import type { User } from "./api";
import { renderAuth } from "./auth-page";
import { ic } from "./icons";
import { navigate, projectPath, takeJump } from "./nav";
import { renderProjects } from "./projects-page";

const authEl = document.getElementById("auth-screen") as HTMLElement;
const projectsEl = document.getElementById("projects-screen") as HTMLElement;
const appEl = document.getElementById("app") as HTMLElement;

type Editor = typeof import("./editor");
let editor: Editor | null = null;
let user: User | null = null;
let notice = "";

// /project/<name>-<8 hex>  or the old  /project/<32 hex>
const PROJECT_URL = /^\/project\/(?:[a-z0-9-]*-)?([0-9a-f]{8}|[0-9a-f]{32})\/?$/;

const homeBtn = document.getElementById("go-home") as HTMLButtonElement;
homeBtn.innerHTML = ic("home");
homeBtn.addEventListener("click", () => navigate("/projects"));

// Very old bookmarks looked like /#/p/<id>. Turn them into the current address.
{
  const old = /^#\/p\/([0-9a-f]{32})$/.exec(location.hash);
  if (old) history.replaceState(null, "", `/project/${old[1]}`);
  else if (location.hash.startsWith("#/")) history.replaceState(null, "", "/projects");
}

function show(which: "auth" | "projects" | "editor") {
  authEl.hidden = which !== "auth";
  projectsEl.hidden = which !== "projects";
  appEl.hidden = which !== "editor";
}

async function loadEditor(): Promise<Editor> {
  editor ??= await import("./editor");
  return editor;
}

async function doRoute(): Promise<void> {
  // ----- not signed in -----
  if (!user) {
    if (editor) await editor.leaveProject();
    let me: api.Me = { user: null, signup: false, first_run: false };
    try {
      me = await api.me();
    } catch {
      notice = "Can't reach the server. Try again in a moment.";
    }
    if (me.user) {
      user = me.user;
    } else {
      document.title = "Sign in · Jacaranda";
      show("auth");
      renderAuth(authEl, {
        signup: me.signup,
        firstRun: me.first_run,
        notice: notice || undefined,
        onDone: (u) => {
          user = u;
          notice = "";
          route();
        },
      });
      notice = "";
      return; // the address stays as it is, so signing in lands on the same page
    }
  }

  // ----- a project -----
  const m = PROJECT_URL.exec(location.pathname);
  if (m) {
    show("editor");
    try {
      const info = await api.resolveProject(m[1]);
      const ed = await loadEditor();
      document.title = `${info.name} · Jacaranda`;
      const pretty = projectPath(info.id, info.name);
      if (location.pathname !== pretty) history.replaceState(null, "", pretty + location.search);
      await ed.openProject(info.id, info.name, takeJump() ?? undefined);
    } catch {
      navigate("/projects", true); // not found, or not yours
    }
    return;
  }

  // ----- anything else is the project list -----
  if (location.pathname !== "/projects") {
    history.replaceState(null, "", "/projects");
  }
  if (editor) {
    const left = await editor.leaveProject();
    if (!left) {
      const id = editor.currentProject();
      if (id) history.replaceState(null, "", `/project/${id}`);
      return;
    }
  }
  document.title = "Projects · Jacaranda";
  show("projects");
  await renderProjects(projectsEl, {
    user,
    onOpen: (id) => navigate(`/project/${id}`), // rewritten to the name form on arrival
    onLogout: () => void logout(),
    onUser: (u) => {
      user = u;
    },
  });
}

// Run route changes one at a time.
let chain: Promise<void> = Promise.resolve();
function route(): void {
  chain = chain.then(doRoute).catch((e) => console.error(e));
}

async function logout(): Promise<void> {
  if (editor && !(await editor.leaveProject())) return;
  try {
    await api.logout();
  } catch {
    /* the cookie is cleared by the server; ignore network errors */
  }
  user = null;
  history.replaceState(null, "", "/projects");
  route();
}

window.addEventListener("popstate", route); // back and forward buttons
window.addEventListener("routechange", route);
window.addEventListener("auth-expired", () => {
  if (!user) return;
  user = null;
  notice = "Your session ended. Please sign in again.";
  route();
});

route();
