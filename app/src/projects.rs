//! Projects, tags and cross-project search.

use crate::{
    api::{bad, ApiError, Shared},
    auth::{authenticate, db_err, random_hex, Auth},
    db::{self, ProjectRow, User},
    files,
};
use axum::{
    extract::{DefaultBodyLimit, FromRequestParts, Path as UrlPath, Query, RawPathParams, State},
    http::{request::Parts, Method, StatusCode},
    routing::{get, patch, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;

const MAX_PROJECTS: i64 = 500;
const MAX_TAGS: i64 = 100;

const STARTER: &str =
    "\\documentclass{article}\n\\begin{document}\nHello, world.\n\\end{document}\n";

pub fn clean_name(s: &str, max: usize) -> Option<String> {
    let t = s.trim();
    let n = t.chars().count();
    if n == 0 || n > max || t.chars().any(|c| c.is_control()) {
        None
    } else {
        Some(t.to_string())
    }
}

fn valid_pid(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Project not found.")
}

fn io_err(e: std::io::Error) -> ApiError {
    eprintln!("io error: {e}");
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong.")
}

// ---------- the project a request is about ----------

/// Resolves `{pid}` in the URL to a project folder, after checking that the signed-in
/// user owns it. Handlers that take this can only ever touch their own project.
pub struct Proj {
    pub id: String,
    pub name: String,
    pub root: PathBuf,
    pub user: User,
}

impl FromRequestParts<Shared> for Proj {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, s: &Shared) -> Result<Self, ApiError> {
        let (user, _) = authenticate(&parts.headers, s)?;

        let raw = RawPathParams::from_request_parts(parts, s)
            .await
            .map_err(|_| bad("Bad request."))?;
        let pid = raw
            .iter()
            .find(|(k, _)| *k == "pid")
            .map(|(_, v)| v.to_string())
            .ok_or_else(|| bad("Bad request."))?;
        if !valid_pid(&pid) {
            return Err(not_found());
        }
        let name =
            s.db.project_name(&pid, &user.id)
                .map_err(db_err)?
                .ok_or_else(not_found)?;

        // Editing files counts as "modified"; compiling and reading do not.
        if matches!(parts.method, Method::PUT | Method::POST | Method::DELETE) {
            let prefix = format!("/api/projects/{pid}");
            let rest = parts.uri.path().strip_prefix(prefix.as_str()).unwrap_or("");
            if ["/files", "/upload", "/mkdir", "/rename", "/git/restore"]
                .iter()
                .any(|p| rest.starts_with(p))
            {
                let _ = s.db.touch_project(&pid);
            }
        }

        let root = s.projects_dir().join(&pid);
        let _ = tokio::fs::create_dir_all(&root).await;
        Ok(Proj {
            id: pid,
            name,
            root,
            user,
        })
    }
}

// ---------- routes ----------

pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/api/projects", get(list).post(create))
        .route(
            "/api/projects/{pid}",
            get(get_one).patch(rename_project).delete(delete_project),
        )
        .route("/api/projects/{pid}/tags", put(set_tags))
        .route("/api/tags", get(list_tags).post(create_tag))
        .route("/api/tags/{id}", patch(update_tag).delete(delete_tag))
        .route("/api/search", get(search))
        .route("/api/resolve/{short}", get(resolve))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(state)
}

/// The full id and name of one of your projects, from the start of its id.
async fn resolve(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    UrlPath(short): UrlPath<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ok = (8..=32).contains(&short.len())
        && short
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !ok {
        return Err(not_found());
    }
    match s.db.project_by_prefix(&short, &u.id).map_err(db_err)? {
        Some((id, name)) => Ok(Json(json!({ "id": id, "name": name }))),
        None => Err(not_found()),
    }
}

#[derive(Deserialize)]
struct NameBody {
    name: String,
}

async fn list(
    State(s): State<Shared>,
    Auth(u, _): Auth,
) -> Result<Json<Vec<ProjectRow>>, ApiError> {
    Ok(Json(s.db.list_projects(&u.id).map_err(db_err)?))
}

async fn create(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    Json(b): Json<NameBody>,
) -> Result<Json<ProjectRow>, ApiError> {
    let name = clean_name(&b.name, 100)
        .ok_or_else(|| bad("Enter a project name (up to 100 characters)."))?;
    if s.db.count_projects(&u.id).map_err(db_err)? >= MAX_PROJECTS {
        return Err(bad("You have reached the project limit."));
    }
    let id = random_hex(16);
    let dir = s.projects_dir().join(&id);
    tokio::fs::create_dir_all(&dir).await.map_err(io_err)?;
    tokio::fs::write(dir.join("main.tex"), STARTER)
        .await
        .map_err(io_err)?;
    if let Err(e) = s.db.create_project(&id, &u.id, &name) {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        return Err(db_err(e));
    }
    let n = db::now();
    Ok(Json(ProjectRow {
        id,
        name,
        created_at: n,
        modified_at: n,
        tags: vec![],
    }))
}

async fn get_one(p: Proj) -> Json<serde_json::Value> {
    Json(json!({ "id": p.id, "name": p.name }))
}

async fn rename_project(
    State(s): State<Shared>,
    p: Proj,
    Json(b): Json<NameBody>,
) -> Result<StatusCode, ApiError> {
    let name = clean_name(&b.name, 100)
        .ok_or_else(|| bad("Enter a project name (up to 100 characters)."))?;
    s.db.rename_project(&p.id, &p.user.id, &name)
        .map_err(db_err)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_project(State(s): State<Shared>, p: Proj) -> Result<StatusCode, ApiError> {
    let _g = s.compile_lock.lock().await; // not while latexmk is running in it
    match tokio::fs::remove_dir_all(&p.root).await {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(io_err(e)),
    }
    s.db.delete_project(&p.id, &p.user.id).map_err(db_err)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct TagIds {
    tag_ids: Vec<String>,
}

async fn set_tags(
    State(s): State<Shared>,
    p: Proj,
    Json(b): Json<TagIds>,
) -> Result<StatusCode, ApiError> {
    if b.tag_ids.len() > 100 {
        return Err(bad("Too many tags."));
    }
    s.db.set_project_tags(&p.id, &p.user.id, &b.tag_ids)
        .map_err(db_err)?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------- tags ----------

#[derive(Deserialize)]
struct TagBody {
    name: String,
    color: String,
}

fn valid_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn clean_tag(b: &TagBody) -> Result<(String, String), ApiError> {
    let name =
        clean_name(&b.name, 40).ok_or_else(|| bad("Enter a tag name (up to 40 characters)."))?;
    if !valid_color(&b.color) {
        return Err(bad("Pick a colour like #8b5cf6."));
    }
    Ok((name, b.color.to_lowercase()))
}

async fn list_tags(
    State(s): State<Shared>,
    Auth(u, _): Auth,
) -> Result<Json<Vec<db::TagRow>>, ApiError> {
    Ok(Json(s.db.list_tags(&u.id).map_err(db_err)?))
}

async fn create_tag(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    Json(b): Json<TagBody>,
) -> Result<Json<db::TagRow>, ApiError> {
    let (name, color) = clean_tag(&b)?;
    if s.db.count_tags(&u.id).map_err(db_err)? >= MAX_TAGS {
        return Err(bad("You have reached the tag limit."));
    }
    let id = random_hex(8);
    s.db.create_tag(&id, &u.id, &name, &color).map_err(db_err)?;
    Ok(Json(db::TagRow { id, name, color }))
}

async fn update_tag(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    UrlPath(id): UrlPath<String>,
    Json(b): Json<TagBody>,
) -> Result<StatusCode, ApiError> {
    let (name, color) = clean_tag(&b)?;
    match s.db.update_tag(&id, &u.id, &name, &color).map_err(db_err)? {
        0 => Err(ApiError::new(StatusCode::NOT_FOUND, "Tag not found.")),
        _ => Ok(StatusCode::NO_CONTENT),
    }
}

async fn delete_tag(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    match s.db.delete_tag(&id, &u.id).map_err(db_err)? {
        0 => Err(ApiError::new(StatusCode::NOT_FOUND, "Tag not found.")),
        _ => Ok(StatusCode::NO_CONTENT),
    }
}

// ---------- search across your projects ----------

#[derive(Deserialize)]
struct SearchQuery {
    q: String,
}

#[derive(Serialize)]
struct Hit {
    project_id: String,
    project_name: String,
    path: String,
    line: usize,
    text: String,
}

const MAX_HITS: usize = 200;

async fn search(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    Query(q): Query<SearchQuery>,
) -> Result<Json<Vec<Hit>>, ApiError> {
    let needle = q.q.trim().to_lowercase();
    let n = needle.chars().count();
    if !(2..=100).contains(&n) {
        return Err(bad("Search for 2 to 100 characters."));
    }
    let projects = s.db.project_names(&u.id).map_err(db_err)?;
    let base = s.projects_dir();

    let hits = tokio::task::spawn_blocking(move || {
        let mut hits: Vec<Hit> = Vec::new();
        'all: for (pid, pname) in projects {
            let root = base.join(&pid);
            let Ok(entries) = files::list(&root) else {
                continue;
            };
            for e in entries {
                if e.kind != "file" || !e.text || e.size > 1_000_000 {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(root.join(&e.path)) else {
                    continue;
                };
                let mut per_file = 0;
                for (i, line) in text.lines().enumerate() {
                    if line.to_lowercase().contains(&needle) {
                        hits.push(Hit {
                            project_id: pid.clone(),
                            project_name: pname.clone(),
                            path: e.path.clone(),
                            line: i + 1,
                            text: line.trim().chars().take(200).collect(),
                        });
                        per_file += 1;
                        if hits.len() >= MAX_HITS {
                            break 'all;
                        }
                        if per_file >= 5 {
                            break;
                        }
                    }
                }
            }
        }
        hits
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Search failed."))?;
    Ok(Json(hits))
}

// ---------- migration from the single-project layout ----------

/// Before accounts existed, one project lived directly in the data folder. When the first
/// account is created, move that project into a project folder owned by it.
pub fn adopt_legacy(s: &crate::api::AppState, uid: &str) {
    let data = &s.data;
    if !(data.join("main.tex").exists() || data.join(".git").exists()) {
        return;
    }
    const KEEP: &[&str] = &[
        "projects",
        "jacaranda.db",
        "jacaranda.db-wal",
        "jacaranda.db-shm",
        "lost+found",
    ];

    let pid = random_hex(16);
    let dest = s.projects_dir().join(&pid);
    if std::fs::create_dir_all(&dest).is_err() {
        return;
    }
    if let Ok(rd) = std::fs::read_dir(data) {
        for e in rd.flatten() {
            let name = e.file_name();
            let n = name.to_string_lossy();
            if KEEP.iter().any(|k| *k == &*n) {
                continue;
            }
            let _ = std::fs::rename(e.path(), dest.join(&name));
        }
    }
    if s.db.create_project(&pid, uid, "Imported project").is_err() {
        eprintln!(
            "warning: could not register the imported project (files are in {})",
            dest.display()
        );
    }
}
