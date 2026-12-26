use axum::{
    body::Body,
    http::{Request, StatusCode},
    Router,
};
use http_body_util::BodyExt;
use latex_editor::{
    api::{full_router, AppState, Shared},
    auth::Config,
    db::Db,
    Runner,
};
use std::sync::Arc;
use tower::ServiceExt;

const PW: &str = "correct horse battery";

fn setup(allow_signup: bool) -> (Router, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("projects")).unwrap();
    let state: Shared = Arc::new(AppState {
        data: dir.path().to_path_buf(),
        runner: Runner::Local,
        compile_lock: Default::default(),
        db: Db::open_memory().unwrap(),
        cfg: Config {
            allow_signup,
            ..Default::default()
        },
        limiter: Default::default(),
    });
    (full_router(state, None), dir)
}

/// Returns (status, session cookie from Set-Cookie, body).
async fn call(
    app: &Router,
    method: &str,
    uri: &str,
    cookie: Option<&str>,
    body: Option<&str>,
    headers: &[(&str, &str)],
) -> (StatusCode, Option<String>, String) {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(c) = cookie {
        b = b.header("cookie", c);
    }
    if body.is_some() {
        b = b.header("content-type", "application/json");
    }
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    let resp = app
        .clone()
        .oneshot(b.body(Body::from(body.unwrap_or("").to_string())).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let set = resp
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string());
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, set, String::from_utf8_lossy(&bytes).into_owned())
}

async fn signup(app: &Router, email: &str) -> String {
    let body = format!(r#"{{"email":"{email}","name":"Test","password":"{PW}"}}"#);
    let (s, cookie, text) = call(app, "POST", "/api/auth/signup", None, Some(&body), &[]).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    cookie.expect("session cookie")
}

async fn new_project(app: &Router, cookie: &str) -> String {
    let (s, _, text) = call(
        app,
        "POST",
        "/api/projects",
        Some(cookie),
        Some(r#"{"name":"P"}"#),
        &[],
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{text}");
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    v["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn api_requires_sign_in() {
    let (app, _d) = setup(false);
    for uri in ["/api/projects", "/api/tags", "/api/search?q=hello"] {
        let (s, _, _) = call(&app, "GET", uri, None, None, &[]).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{uri}");
    }
}

#[tokio::test]
async fn only_the_first_signup_is_open_by_default() {
    let (app, _d) = setup(false);
    signup(&app, "a@example.com").await;
    let body = format!(r#"{{"email":"b@example.com","name":"B","password":"{PW}"}}"#);
    let (s, _, _) = call(&app, "POST", "/api/auth/signup", None, Some(&body), &[]).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn weak_passwords_are_refused() {
    let (app, _d) = setup(false);
    let body = r#"{"email":"a@example.com","name":"A","password":"short"}"#;
    let (s, _, _) = call(&app, "POST", "/api/auth/signup", None, Some(body), &[]).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn login_checks_the_password() {
    let (app, _d) = setup(false);
    signup(&app, "a@example.com").await;

    let wrong = r#"{"email":"a@example.com","password":"not the password"}"#;
    let (s, cookie, _) = call(&app, "POST", "/api/auth/login", None, Some(wrong), &[]).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert!(cookie.is_none());

    let unknown = format!(r#"{{"email":"nobody@example.com","password":"{PW}"}}"#);
    let (s, _, _) = call(&app, "POST", "/api/auth/login", None, Some(&unknown), &[]).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    let right = format!(r#"{{"email":"A@Example.com","password":"{PW}"}}"#);
    let (s, cookie, _) = call(&app, "POST", "/api/auth/login", None, Some(&right), &[]).await;
    assert_eq!(s, StatusCode::OK);
    assert!(cookie.is_some());
}

#[tokio::test]
async fn repeated_failures_lock_the_account() {
    let (app, _d) = setup(false);
    signup(&app, "a@example.com").await;
    let wrong = r#"{"email":"a@example.com","password":"wrong wrong wrong"}"#;
    for _ in 0..5 {
        call(&app, "POST", "/api/auth/login", None, Some(wrong), &[]).await;
    }
    let right = format!(r#"{{"email":"a@example.com","password":"{PW}"}}"#);
    let (s, _, _) = call(&app, "POST", "/api/auth/login", None, Some(&right), &[]).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn users_cannot_see_each_others_projects() {
    let (app, _d) = setup(true);
    let a = signup(&app, "a@example.com").await;
    let b = signup(&app, "b@example.com").await;
    let pid = new_project(&app, &a).await;

    let files = format!("/api/projects/{pid}/files");
    let (s, _, _) = call(&app, "GET", &files, Some(&a), None, &[]).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _, _) = call(&app, "GET", &files, Some(&b), None, &[]).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = call(
        &app,
        "DELETE",
        &format!("/api/projects/{pid}"),
        Some(&b),
        None,
        &[],
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let (_, _, list) = call(&app, "GET", "/api/projects", Some(&b), None, &[]).await;
    assert_eq!(list.trim(), "[]");
}

#[tokio::test]
async fn project_files_round_trip_and_reject_traversal() {
    let (app, _d) = setup(false);
    let c = signup(&app, "a@example.com").await;
    let pid = new_project(&app, &c).await;
    let base = format!("/api/projects/{pid}/files");

    let (s, _, _) = call(
        &app,
        "PUT",
        &format!("{base}/chapters/a.tex"),
        Some(&c),
        Some("hello"),
        &[],
    )
    .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _, text) = call(
        &app,
        "GET",
        &format!("{base}/chapters/a.tex"),
        Some(&c),
        None,
        &[],
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(text, "hello");

    for bad in ["..%2Fevil.tex", "%2e%2e/evil.tex", ".git/config"] {
        let (s, _, _) = call(
            &app,
            "PUT",
            &format!("{base}/{bad}"),
            Some(&c),
            Some("x"),
            &[],
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }

    let (s, _, text) = call(&app, "GET", "/api/search?q=hello", Some(&c), None, &[]).await;
    assert_eq!(s, StatusCode::OK);
    assert!(text.contains("chapters/a.tex"), "{text}");
}

#[tokio::test]
async fn cross_site_posts_are_blocked() {
    let (app, _d) = setup(false);
    let body = r#"{"email":"a@example.com","password":"whatever it is"}"#;
    let (s, _, _) = call(
        &app,
        "POST",
        "/api/auth/login",
        None,
        Some(body),
        &[("origin", "https://evil.example"), ("host", "editor.local")],
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    let (s, _, _) = call(
        &app,
        "POST",
        "/api/auth/login",
        None,
        Some(body),
        &[("origin", "http://editor.local"), ("host", "editor.local")],
    )
    .await;
    assert_ne!(s, StatusCode::FORBIDDEN);
}
