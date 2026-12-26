export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Me {
  user: User | null;
  /** Whether the sign-up form should be offered. */
  signup: boolean;
  first_run: boolean;
}

export interface ProjectInfo {
  id: string;
  name: string;
  /** Unix seconds. */
  created_at: number;
  modified_at: number;
  tags: string[];
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface SearchHit {
  project_id: string;
  project_name: string;
  path: string;
  line: number;
  text: string;
}

export interface Entry {
  path: string;
  kind: "file" | "dir";
  size: number;
  text: boolean;
}

export interface CompileResult {
  status: "success" | "failed" | "timed_out";
  exit_code: number | null;
  /** Project-relative PDF path, only on success. */
  pdf: string | null;
  output: string;
  tex_log: string | null;
  duration_ms: number;
}

export interface Change {
  path: string;
  status: "added" | "modified" | "deleted";
}

export interface Commit {
  hash: string;
  short: string;
  /** ISO 8601 */
  date: string;
  subject: string;
}

export interface GitDiff {
  files: Change[];
  patch: string;
  truncated: boolean;
}

export interface PackageCheck {
  /** False outside the Docker deployment, where nothing can be installed. */
  supported: boolean;
  missing: { file: string; package: string | null }[];
  /** The TeX Live packages to install. */
  packages: string[];
  note: string | null;
}

export interface InstallResult {
  ok: boolean;
  output: string;
}

/** Encode each path segment but keep the `/` separators. */
const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");

async function check(r: Response): Promise<Response> {
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const body = await r.json();
      if (body && typeof body.error === "string") msg = body.error;
    } catch {
      /* not JSON, keep the status text */
    }
    // A 401 anywhere except the sign-in calls means the session ended.
    if (r.status === 401) {
      let path = "";
      try {
        path = new URL(r.url, location.href).pathname;
      } catch {
        /* ignore */
      }
      if (!path.startsWith("/api/auth/")) window.dispatchEvent(new Event("auth-expired"));
    }
    throw new Error(msg);
  }
  return r;
}

async function getJson<T>(url: string): Promise<T> {
  return (await check(await fetch(url))).json();
}

async function send(method: string, url: string, body?: unknown): Promise<Response> {
  return check(
    await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

// ---------- accounts ----------

export const me = () => getJson<Me>("/api/auth/me");

export async function login(email: string, password: string): Promise<User> {
  return (await send("POST", "/api/auth/login", { email, password })).json().then((r) => r.user);
}

export async function signup(email: string, name: string, password: string): Promise<User> {
  return (await send("POST", "/api/auth/signup", { email, name, password })).json().then((r) => r.user);
}

export async function logout(): Promise<void> {
  await send("POST", "/api/auth/logout");
}

export async function updateName(name: string): Promise<User> {
  return (await send("PATCH", "/api/auth/account", { name })).json().then((r) => r.user);
}

export async function changePassword(current: string, next: string): Promise<void> {
  await send("POST", "/api/auth/password", { current, new: next });
}

// ---------- projects and tags ----------

export const listProjects = () => getJson<ProjectInfo[]>("/api/projects");

export async function createProject(name: string): Promise<ProjectInfo> {
  return (await send("POST", "/api/projects", { name })).json();
}

export const getProject = (id: string) => getJson<{ id: string; name: string }>(`/api/projects/${id}`);

export const resolveProject = (short: string) =>
  getJson<{ id: string; name: string }>(`/api/resolve/${short}`);

export async function renameProject(id: string, name: string): Promise<void> {
  await send("PATCH", `/api/projects/${id}`, { name });
}

export async function deleteProject(id: string): Promise<void> {
  await send("DELETE", `/api/projects/${id}`);
}

export async function setProjectTags(id: string, tagIds: string[]): Promise<void> {
  await send("PUT", `/api/projects/${id}/tags`, { tag_ids: tagIds });
}

export const listTags = () => getJson<Tag[]>("/api/tags");

export async function createTag(name: string, color: string): Promise<Tag> {
  return (await send("POST", "/api/tags", { name, color })).json();
}

export async function updateTag(id: string, name: string, color: string): Promise<void> {
  await send("PATCH", `/api/tags/${id}`, { name, color });
}

export async function deleteTag(id: string): Promise<void> {
  await send("DELETE", `/api/tags/${id}`);
}

export const searchAll = (q: string) => getJson<SearchHit[]>(`/api/search?q=${encodeURIComponent(q)}`);

// ---------- the open project ----------

let pid: string | null = null;

export function setProject(id: string | null): void {
  pid = id;
}

const base = (): string => {
  if (!pid) throw new Error("No project is open.");
  return `/api/projects/${pid}`;
};

export async function listFiles(): Promise<Entry[]> {
  return getJson<Entry[]>(`${base()}/files`);
}

export async function readFile(path: string): Promise<string> {
  return (await check(await fetch(`${base()}/files/${enc(path)}`))).text();
}

export async function writeFile(path: string, text: string): Promise<void> {
  await check(
    await fetch(`${base()}/files/${enc(path)}`, {
      method: "PUT",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: text,
    }),
  );
}

/** Upload raw bytes (images, PDFs, any text file). Fails with 409 if it exists, unless `overwrite`. */
export async function uploadFile(path: string, data: Blob, overwrite = false): Promise<void> {
  await check(
    await fetch(`${base()}/upload/${enc(path)}${overwrite ? "?overwrite=1" : ""}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: data,
    }),
  );
}

export async function deletePath(path: string): Promise<void> {
  await check(await fetch(`${base()}/files/${enc(path)}`, { method: "DELETE" }));
}

export const mkdir = (path: string) => send("POST", `${base()}/mkdir`, { path });
export const rename = (from: string, to: string) => send("POST", `${base()}/rename`, { from, to });

export async function compile(main: string): Promise<CompileResult> {
  return (await send("POST", `${base()}/compile`, { main })).json();
}

/** URL for a compiled PDF. The timestamp keeps the browser from reusing an old copy. */
export const pdfUrl = (path: string) => `${base()}/pdf/${enc(path)}?t=${Date.now()}`;

export const rawUrl = (path: string) => `${base()}/raw/${enc(path)}?t=${Date.now()}`;

// ---------- missing packages ----------

/** Which TeX Live packages the project needs but the install lacks. `log` is the LaTeX log. */
export async function checkPackages(log: string): Promise<PackageCheck> {
  return (await send("POST", `${base()}/packages/check`, { log: log.slice(0, 400_000) })).json();
}

export async function installPackages(packages: string[]): Promise<InstallResult> {
  return (await send("POST", `${base()}/packages/install`, { packages })).json();
}

// ---------- git history ----------

export const gitStatus = () => getJson<Change[]>(`${base()}/git/status`);
export const gitLog = () => getJson<Commit[]>(`${base()}/git/log`);
/** Uncommitted changes compared with the last commit. */
export const gitDiff = () => getJson<GitDiff>(`${base()}/git/diff`);
/** What one commit changed. */
export const gitShow = (hash: string) =>
  getJson<GitDiff>(`${base()}/git/show/${encodeURIComponent(hash)}`);

export async function gitCommit(message: string): Promise<Commit> {
  return (await send("POST", `${base()}/git/commit`, { message })).json();
}

/** Restore one file, or the whole project when `path` is omitted. */
export async function gitRestore(hash: string, path?: string): Promise<void> {
  await send("POST", `${base()}/git/restore`, { hash, path: path ?? null });
}
