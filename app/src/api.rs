//! HTTP API: project files, uploads, PDF serving and compile.
//! Every route is under /api/projects/{pid}/ and requires the `Proj` extractor,
//! which checks that the signed-in user owns that project.

use crate::{
    auth::{self, Config, Limiter},
    compile,
    db::Db,
    files, git_api, packages, paths,
    projects::{self, Proj},
    CompileError, Runner, Status,
};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path as UrlPath, Query, State},
    http::{
        header::{CACHE_CONTROL, CONTENT_TYPE},
        HeaderValue, StatusCode,
    },
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{io::ErrorKind, path::PathBuf, sync::Arc, time::Duration};
use tower_http::{
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
};

/// Largest accepted upload.
const UPLOAD_LIMIT: usize = 25 * 1024 * 1024;

/// Binary types that may be uploaded (text files are allowed via `files::is_text`).
const UPLOAD_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "pdf", "eps", "svg"];

pub struct AppState {
    /// The data folder: `jacaranda.db` and `projects/<id>/`.
    pub data: PathBuf,
    pub runner: Runner,
    /// One compile at a time.
    pub compile_lock: tokio::sync::Mutex<()>,
    pub db: Db,
    pub cfg: Config,
    pub limiter: Limiter,
}

impl AppState {
    pub fn projects_dir(&self) -> PathBuf {
        self.data.join("projects")
    }
}

pub type Shared = Arc<AppState>;

/// Everything: the API, accounts, and (when `static_dir` is given) the built frontend.
pub fn full_router(state: Shared, static_dir: Option<PathBuf>) -> Router {
    let mut app = router(state.clone())
        .merge(git_api::router(state.clone()))
        .merge(projects::router(state.clone()))
        .merge(packages::router(state.clone()))
        .merge(auth::router(state.clone()));

    if let Some(dir) = static_dir {
        let index = dir.join("index.html");
        let viewer = dir.join("viewer.html");
        app = app
            .route_service("/preview", ServeFile::new(viewer))
            // Real files are served as they are; any other address gets the app, so
            // /projects and /project/<id> work when typed or reloaded.
            .fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)))
            .layer(SetResponseHeaderLayer::if_not_present(
                CACHE_CONTROL,
                HeaderValue::from_static("no-cache"),
            ));
    }

    app.layer(middleware::from_fn_with_state(
        state.clone(),
        auth::origin_guard,
    ))
    .layer(middleware::from_fn_with_state(
        state,
        auth::security_headers,
    ))
}

pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/api/projects/{pid}/files", get(list_files))
        .route(
            "/api/projects/{pid}/files/{*path}",
            get(read_file).put(write_file).delete(delete_path),
        )
        .route("/api/projects/{pid}/pdf/{*path}", get(read_pdf))
        .route("/api/projects/{pid}/raw/{*path}", get(read_raw))
        .route("/api/projects/{pid}/mkdir", post(mkdir))
        .route("/api/projects/{pid}/rename", post(rename))
        .route("/api/projects/{pid}/compile", post(compile_project))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        // Added after the layer above, so it keeps its own, larger limit.
        .route(
            "/api/projects/{pid}/upload/{*path}",
            put(upload_file).layer(DefaultBodyLimit::max(UPLOAD_LIMIT)),
        )
        .with_state(state)
}

// ---------- errors ----------

pub struct ApiError(pub StatusCode, pub String);

impl ApiError {
    pub fn new(code: StatusCode, msg: impl Into<String>) -> Self {
        ApiError(code, msg.into())
    }
}

pub fn bad(msg: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, msg)
}

impl From<paths::PathError> for ApiError {
    fn from(e: paths::PathError) -> Self {
        let code = match e {
            paths::PathError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::BAD_REQUEST,
        };
        ApiError(code, e.to_string())
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        let code = match e.kind() {
            ErrorKind::NotFound => StatusCode::NOT_FOUND,
            ErrorKind::AlreadyExists => StatusCode::CONFLICT,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        ApiError(code, e.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

fn not_text() -> ApiError {
    ApiError::new(
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "only text files can be read or written through this API",
    )
}

type PathArgs = UrlPath<(String, String)>;

// ---------- files ----------

async fn list_files(p: Proj) -> Result<Json<Vec<files::Entry>>, ApiError> {
    let root = p.root.clone();
    let entries = tokio::task::spawn_blocking(move || files::list(&root))
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;
    Ok(Json(entries))
}

async fn read_file(p: Proj, UrlPath((_, path)): PathArgs) -> Result<Response, ApiError> {
    let full = paths::resolve(&p.root, &path)?;
    if !files::is_text(&path) {
        return Err(not_text());
    }
    if !tokio::fs::metadata(&full).await?.is_file() {
        return Err(bad("not a file"));
    }
    let bytes = tokio::fs::read(&full).await?;
    let text = String::from_utf8(bytes).map_err(|_| {
        ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "file is not valid UTF-8",
        )
    })?;
    Ok(([(CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response())
}

/// Serve a compiled PDF. Only `.pdf` paths, and only through `resolve`.
async fn read_pdf(p: Proj, UrlPath((_, path)): PathArgs) -> Result<Response, ApiError> {
    let full = paths::resolve(&p.root, &path)?;
    if !path.to_ascii_lowercase().ends_with(".pdf") {
        return Err(bad("only .pdf files can be fetched here"));
    }
    if !tokio::fs::metadata(&full).await?.is_file() {
        return Err(bad("not a file"));
    }
    let bytes = tokio::fs::read(&full).await?;
    Ok((
        [
            (CONTENT_TYPE, "application/pdf"),
            (CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}

const IMAGE_TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("svg", "image/svg+xml"),
    ("webp", "image/webp"),
    ("bmp", "image/bmp"),
];

/// Serve a project image to the image viewer. Images only, and only through `resolve`.
async fn read_raw(p: Proj, UrlPath((_, path)): PathArgs) -> Result<Response, ApiError> {
    let full = paths::resolve(&p.root, &path)?;
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let Some((_, ctype)) = IMAGE_TYPES.iter().find(|(e, _)| *e == ext) else {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "only images can be viewed here",
        ));
    };
    if !tokio::fs::metadata(&full).await?.is_file() {
        return Err(bad("not a file"));
    }
    let bytes = tokio::fs::read(&full).await?;
    Ok(([(CONTENT_TYPE, *ctype), (CACHE_CONTROL, "no-store")], bytes).into_response())
}

async fn write_file(
    p: Proj,
    UrlPath((_, path)): PathArgs,
    body: String,
) -> Result<StatusCode, ApiError> {
    let full = paths::resolve(&p.root, &path)?;
    if !files::is_text(&path) {
        return Err(not_text());
    }
    if let Ok(m) = tokio::fs::metadata(&full).await {
        if m.is_dir() {
            return Err(bad("path is a directory"));
        }
    }
    if let Some(parent) = full.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    tokio::fs::write(&full, body).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn upload_allowed(path: &str) -> bool {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str());
    match ext {
        Some(e) if UPLOAD_EXTENSIONS.iter().any(|x| e.eq_ignore_ascii_case(x)) => true,
        _ => files::is_text(path),
    }
}

#[derive(Deserialize, Default)]
struct UploadQuery {
    overwrite: Option<String>,
}

/// Raw-bytes upload (images, PDFs, or any text file). Refuses to replace an existing
/// file unless `?overwrite=1` is given.
async fn upload_file(
    p: Proj,
    UrlPath((_, path)): PathArgs,
    Query(q): Query<UploadQuery>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let full = paths::resolve(&p.root, &path)?;
    if !upload_allowed(&path) {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "this file type can't be uploaded",
        ));
    }
    match tokio::fs::symlink_metadata(&full).await {
        Ok(m) if m.is_dir() => return Err(bad("path is a directory")),
        Ok(_) if q.overwrite.as_deref() != Some("1") => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "a file with that name already exists",
            ))
        }
        _ => {}
    }
    if let Some(parent) = full.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    tokio::fs::write(&full, &body).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_path(p: Proj, UrlPath((_, path)): PathArgs) -> Result<StatusCode, ApiError> {
    let full = paths::resolve(&p.root, &path)?;
    let meta = tokio::fs::symlink_metadata(&full).await?;
    if meta.is_dir() {
        tokio::fs::remove_dir_all(&full).await?;
    } else {
        tokio::fs::remove_file(&full).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct PathBody {
    path: String,
}

async fn mkdir(p: Proj, Json(b): Json<PathBody>) -> Result<StatusCode, ApiError> {
    let full = paths::resolve(&p.root, &b.path)?;
    tokio::fs::create_dir_all(&full).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct RenameBody {
    from: String,
    to: String,
}

async fn rename(p: Proj, Json(b): Json<RenameBody>) -> Result<StatusCode, ApiError> {
    let from = paths::resolve(&p.root, &b.from)?;
    let to = paths::resolve(&p.root, &b.to)?;
    tokio::fs::symlink_metadata(&from).await?; // 404 if missing
    if to.starts_with(&from) {
        return Err(bad("destination is the same as, or inside, the source"));
    }
    if tokio::fs::try_exists(&to).await? {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "destination already exists",
        ));
    }
    if let Some(parent) = to.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    tokio::fs::rename(&from, &to).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------- compile ----------

#[derive(Deserialize, Default)]
struct CompileReq {
    main: Option<String>,
}

#[derive(Serialize)]
struct CompileResponse {
    status: &'static str,
    exit_code: Option<i32>,
    /// Project-relative path of the PDF, only on success.
    pdf: Option<String>,
    output: String,
    tex_log: Option<String>,
    duration_ms: u128,
}

async fn compile_project(
    State(s): State<Shared>,
    p: Proj,
    req: Option<Json<CompileReq>>,
) -> Result<Json<CompileResponse>, ApiError> {
    let main = req
        .and_then(|Json(r)| r.main)
        .unwrap_or_else(|| "main.tex".to_string());

    let full = paths::resolve(&p.root, &main)?;
    if !tokio::fs::metadata(&full).await?.is_file() {
        return Err(bad("main file is not a file"));
    }

    let _guard = s.compile_lock.lock().await;
    let r = compile(&s.runner, &p.root, &main, Duration::from_secs(60))
        .await
        .map_err(|e| match e {
            CompileError::InvalidMainFile(_) => bad(&e.to_string()),
            _ => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        })?;

    let status = match r.status {
        Status::Success => "success",
        Status::Failed => "failed",
        Status::TimedOut => "timed_out",
    };
    // `compile` guarantees main ends in ".tex".
    let pdf = r
        .pdf
        .is_some()
        .then(|| format!("{}.pdf", main.strip_suffix(".tex").unwrap_or(&main)));

    Ok(Json(CompileResponse {
        status,
        exit_code: r.exit_code,
        pdf,
        output: r.output,
        tex_log: r.tex_log,
        duration_ms: r.duration.as_millis(),
    }))
}
