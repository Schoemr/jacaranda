//! HTTP endpoints for version history, per project.

use crate::{
    api::{ApiError, Shared},
    git, paths,
    projects::Proj,
};
use axum::{
    extract::{Path as UrlPath, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;

pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/api/projects/{pid}/git/status", get(status))
        .route("/api/projects/{pid}/git/log", get(log))
        .route("/api/projects/{pid}/git/diff", get(diff))
        .route("/api/projects/{pid}/git/show/{hash}", get(show))
        .route("/api/projects/{pid}/git/commit", post(commit))
        .route("/api/projects/{pid}/git/restore", post(restore))
        .with_state(state)
}

impl From<git::GitError> for ApiError {
    fn from(e: git::GitError) -> Self {
        use git::GitError::*;
        let code = match e {
            BadRevision | EmptyMessage => StatusCode::BAD_REQUEST,
            NothingToCommit => StatusCode::CONFLICT,
            NotInCommit(_) => StatusCode::NOT_FOUND,
            NotInstalled | Failed(_) | Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        ApiError::new(code, e.to_string())
    }
}

/// Run blocking git work off the async threads.
async fn blocking<T, F>(f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, git::GitError> + Send + 'static,
{
    match tokio::task::spawn_blocking(f).await {
        Ok(r) => r.map_err(ApiError::from),
        Err(e) => Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            e.to_string(),
        )),
    }
}

async fn status(p: Proj) -> Result<Json<Vec<git::Change>>, ApiError> {
    let root = p.root.clone();
    Ok(Json(blocking(move || git::status(&root)).await?))
}

async fn log(p: Proj) -> Result<Json<Vec<git::Commit>>, ApiError> {
    let root = p.root.clone();
    Ok(Json(blocking(move || git::log(&root, 200)).await?))
}

async fn diff(p: Proj) -> Result<Json<git::Diff>, ApiError> {
    let root = p.root.clone();
    Ok(Json(blocking(move || git::working_diff(&root)).await?))
}

async fn show(
    p: Proj,
    UrlPath((_, hash)): UrlPath<(String, String)>,
) -> Result<Json<git::Diff>, ApiError> {
    let root = p.root.clone();
    Ok(Json(blocking(move || git::show(&root, &hash)).await?))
}

#[derive(Deserialize)]
struct CommitBody {
    message: String,
}

async fn commit(
    State(s): State<Shared>,
    p: Proj,
    Json(b): Json<CommitBody>,
) -> Result<Json<git::Commit>, ApiError> {
    let _g = s.compile_lock.lock().await; // don't commit while latexmk is writing files
    let root = p.root.clone();
    Ok(Json(
        blocking(move || git::commit(&root, &b.message)).await?,
    ))
}

#[derive(Deserialize)]
struct RestoreBody {
    hash: String,
    /// Restore just this file. Omit to restore the whole project.
    path: Option<String>,
}

async fn restore(
    State(s): State<Shared>,
    p: Proj,
    Json(b): Json<RestoreBody>,
) -> Result<StatusCode, ApiError> {
    if let Some(path) = &b.path {
        paths::resolve(&p.root, path)?;
    }
    let _g = s.compile_lock.lock().await;
    let root = p.root.clone();
    blocking(move || git::restore(&root, &b.hash, b.path.as_deref())).await?;
    Ok(StatusCode::NO_CONTENT)
}
