// Page navigation without reloads, the "jump to this line" handoff, and project addresses.

export interface Jump {
  file: string;
  line: number;
}

let pending: Jump | null = null;

export const setJump = (j: Jump): void => {
  pending = j;
};

export const takeJump = (): Jump | null => {
  const j = pending;
  pending = null;
  return j;
};

/** Go to a path such as "/projects" or "/project/<id>" and let the app react. */
export function navigate(path: string, replace = false): void {
  if (location.pathname !== path) {
    history[replace ? "replaceState" : "pushState"](null, "", path);
  }
  window.dispatchEvent(new Event("routechange"));
}

/** "Assessment 4" becomes "assessment-4". */
export const slugify = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "") || "project";

/** The address of a project: its name plus the first 8 characters of its id. */
export const projectPath = (id: string, name: string): string =>
  `/project/${slugify(name)}-${id.slice(0, 8)}`;
