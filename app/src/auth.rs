//! Accounts, sessions and request guards.

use crate::{
    api::{bad, ApiError, Shared},
    db::{self, CreateUserError, User},
    projects,
};
use argon2::{
    password_hash::{
        rand_core::{OsRng, RngCore},
        PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
    },
    Argon2,
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Request, State},
    http::{
        header::{CACHE_CONTROL, COOKIE, HOST, ORIGIN, SET_COOKIE},
        request::Parts,
        HeaderMap, HeaderValue, Method, StatusCode,
    },
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    convert::Infallible,
    net::SocketAddr,
    sync::{Mutex, OnceLock},
};

const COOKIE_NAME: &str = "jc_session";
/// A session lives at most 30 days, and ends after 7 days without use.
const SESSION_SECS: i64 = 30 * 24 * 3600;
const IDLE_SECS: i64 = 7 * 24 * 3600;

const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; \
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; \
connect-src 'self' https:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; \
form-action 'self'; frame-ancestors 'none'";

// ---------- configuration ----------

#[derive(Clone, Debug, Default)]
pub struct Config {
    /// Allow new accounts after the first one.
    pub allow_signup: bool,
    /// Add `Secure` to the session cookie (needs HTTPS).
    pub cookie_secure: bool,
    /// Trust X-Forwarded-For / X-Forwarded-Host from a reverse proxy.
    pub trust_proxy: bool,
    /// Send a Content-Security-Policy header.
    pub csp: bool,
    /// Extra origins allowed to make state-changing requests.
    pub allowed_origins: Vec<String>,
}

fn flag(name: &str) -> bool {
    std::env::var(name)
        .map(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false)
}

impl Config {
    pub fn from_env() -> Config {
        Config {
            allow_signup: flag("ALLOW_SIGNUP"),
            cookie_secure: flag("COOKIE_SECURE"),
            trust_proxy: flag("TRUST_PROXY"),
            csp: false, // main.rs turns this on when it serves the frontend
            allowed_origins: std::env::var("ALLOWED_ORIGINS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty())
                .collect(),
        }
    }
}

// ---------- helpers ----------

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    OsRng.fill_bytes(&mut b);
    hex(&b)
}

fn hash_token(t: &str) -> String {
    hex(&Sha256::digest(t.as_bytes()))
}

pub fn db_err(e: rusqlite::Error) -> ApiError {
    eprintln!("database error: {e}");
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong.")
}

fn unauth() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "Please sign in.")
}

fn too_many(wait: i64) -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        format!(
            "Too many attempts. Try again in {} minute(s).",
            (wait + 59) / 60
        ),
    )
}

fn hash_password(pw: &str) -> Option<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .ok()
        .map(|h| h.to_string())
}

fn verify_password(pw: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .ok()
        .map(|p| Argon2::default().verify_password(pw.as_bytes(), &p).is_ok())
        .unwrap_or(false)
}

static DUMMY: OnceLock<String> = OnceLock::new();

/// A real hash to check against when the email is unknown, so timing doesn't reveal it.
fn dummy_hash() -> &'static str {
    DUMMY.get_or_init(|| hash_password("not-a-real-password").unwrap_or_default())
}

/// Compute the dummy hash now instead of during the first login.
pub fn warm_up() {
    let _ = dummy_hash();
}

async fn hash_blocking(pw: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || hash_password(&pw))
        .await
        .ok()
        .flatten()
        .ok_or_else(|| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong."))
}

fn valid_email(e: &str) -> bool {
    if e.len() < 5 || e.len() > 254 || e.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let mut parts = e.split('@');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(l), Some(d), None)
            if !l.is_empty() && d.contains('.') && !d.starts_with('.') && !d.ends_with('.')
    )
}

fn check_password(pw: &str, email: &str) -> Result<(), ApiError> {
    let n = pw.chars().count();
    if !(10..=128).contains(&n) {
        return Err(bad("Password must be between 10 and 128 characters."));
    }
    if pw.to_lowercase() == email {
        return Err(bad("Password must not be your email address."));
    }
    Ok(())
}

fn cookie(token: &str, max_age: i64, secure: bool) -> String {
    format!(
        "{COOKIE_NAME}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}{}",
        if secure { "; Secure" } else { "" }
    )
}

fn with_cookie(mut resp: Response, value: &str) -> Response {
    if let Ok(v) = HeaderValue::from_str(value) {
        resp.headers_mut().append(SET_COOKIE, v);
    }
    resp
}

fn session_token(h: &HeaderMap) -> Option<String> {
    let prefix = format!("{COOKIE_NAME}=");
    for v in h.get_all(COOKIE) {
        if let Ok(s) = v.to_str() {
            for part in s.split(';') {
                if let Some(t) = part.trim().strip_prefix(prefix.as_str()) {
                    if t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()) {
                        return Some(t.to_string());
                    }
                }
            }
        }
    }
    None
}

/// The signed-in user and the hash of their session token.
pub fn authenticate(h: &HeaderMap, s: &crate::api::AppState) -> Result<(User, String), ApiError> {
    let token = session_token(h).ok_or_else(unauth)?;
    let th = hash_token(&token);
    match s.db.session_user(&th, IDLE_SECS) {
        Ok(Some(u)) => Ok((u, th)),
        Ok(None) => Err(unauth()),
        Err(e) => Err(db_err(e)),
    }
}

fn start_session(s: &crate::api::AppState, uid: &str) -> Result<String, ApiError> {
    let token = random_hex(32);
    s.db.create_session(&hash_token(&token), uid, db::now() + SESSION_SECS)
        .map_err(db_err)?;
    Ok(cookie(&token, SESSION_SECS, s.cfg.cookie_secure))
}

// ---------- extractors ----------

/// A signed-in user (and the hash of the session they used).
pub struct Auth(pub User, pub String);

impl FromRequestParts<Shared> for Auth {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, s: &Shared) -> Result<Self, ApiError> {
        authenticate(&parts.headers, s).map(|(u, t)| Auth(u, t))
    }
}

/// The client's IP address, for rate limiting.
pub struct Client(pub String);

impl FromRequestParts<Shared> for Client {
    type Rejection = Infallible;
    async fn from_request_parts(parts: &mut Parts, s: &Shared) -> Result<Self, Infallible> {
        let mut ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip().to_string())
            .unwrap_or_else(|| "unknown".to_string());
        if s.cfg.trust_proxy {
            // The last entry is the one our own proxy added; earlier ones can be forged.
            if let Some(v) = parts
                .headers
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
            {
                if let Some(last) = v.split(',').next_back() {
                    let t = last.trim();
                    if !t.is_empty() && t.len() <= 64 {
                        ip = t.to_string();
                    }
                }
            }
        }
        Ok(Client(ip))
    }
}

// ---------- rate limiting ----------

struct Entry {
    fails: u32,
    first: i64,
    locked_until: i64,
}

#[derive(Default)]
pub struct Limiter(Mutex<HashMap<String, Entry>>);

impl Limiter {
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Seconds left if `key` is locked out.
    pub fn blocked(&self, key: &str) -> Option<i64> {
        let n = db::now();
        self.map()
            .get(key)
            .filter(|e| e.locked_until > n)
            .map(|e| e.locked_until - n)
    }

    /// Record an attempt. After `max` within `window` seconds the key is locked for `lock` seconds.
    pub fn fail(&self, key: &str, max: u32, window: i64, lock: i64) {
        let n = db::now();
        let mut m = self.map();
        if m.len() > 10_000 {
            m.retain(|_, e| e.locked_until > n || n - e.first < window);
        }
        let e = m.entry(key.to_string()).or_insert(Entry {
            fails: 0,
            first: n,
            locked_until: 0,
        });
        if n - e.first > window && e.locked_until <= n {
            e.fails = 0;
            e.first = n;
        }
        e.fails += 1;
        if e.fails >= max {
            e.locked_until = n + lock;
            e.fails = 0;
            e.first = n;
        }
    }

    pub fn clear(&self, key: &str) {
        self.map().remove(key);
    }
}

// ---------- middleware ----------

/// Reject state-changing requests that come from another site.
pub async fn origin_guard(State(s): State<Shared>, req: Request, next: Next) -> Response {
    let safe = matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if !safe {
        if let Some(o) = req.headers().get(ORIGIN) {
            let origin = o.to_str().unwrap_or("").trim_end_matches('/');
            let host_of = |name: &str| {
                req.headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string)
            };
            let origin_host = origin.split_once("://").map(|(_, h)| h.to_string());
            let same = match origin_host {
                Some(h) => {
                    host_of(HOST.as_str()).as_deref() == Some(h.as_str())
                        || (s.cfg.trust_proxy
                            && host_of("x-forwarded-host").as_deref() == Some(h.as_str()))
                }
                None => false,
            };
            let listed = s.cfg.allowed_origins.iter().any(|a| a == origin);
            if !same && !listed {
                return ApiError::new(StatusCode::FORBIDDEN, "Cross-origin request blocked.")
                    .into_response();
            }
        }
    }
    next.run(req).await
}

pub async fn security_headers(State(s): State<Shared>, req: Request, next: Next) -> Response {
    let is_api = req.uri().path().starts_with("/api/");
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    h.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    if is_api && !h.contains_key(CACHE_CONTROL) {
        h.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    if s.cfg.csp {
        h.insert("content-security-policy", HeaderValue::from_static(CSP));
    }
    resp
}

// ---------- routes ----------

pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/api/auth/me", get(me))
        .route("/api/auth/signup", post(signup))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/account", patch(update_account))
        .route("/api/auth/password", post(change_password))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(state)
}

async fn me(State(s): State<Shared>, headers: HeaderMap) -> Json<serde_json::Value> {
    let user = authenticate(&headers, &s).ok().map(|(u, _)| u);
    let count = s.db.user_count().unwrap_or(1);
    Json(json!({
        "user": user,
        "signup": count == 0 || s.cfg.allow_signup,
        "first_run": count == 0,
    }))
}

#[derive(Deserialize)]
struct SignupBody {
    email: String,
    name: String,
    password: String,
}

async fn signup(
    State(s): State<Shared>,
    Client(ip): Client,
    Json(b): Json<SignupBody>,
) -> Result<Response, ApiError> {
    let ik = format!("s:{ip}");
    if let Some(w) = s.limiter.blocked(&ik) {
        return Err(too_many(w));
    }
    s.limiter.fail(&ik, 10, 3600, 3600); // every attempt counts

    let email = b.email.trim().to_lowercase();
    if !valid_email(&email) {
        return Err(bad("Enter a valid email address."));
    }
    let name = projects::clean_name(&b.name, 60)
        .ok_or_else(|| bad("Enter your name (up to 60 characters)."))?;
    check_password(&b.password, &email)?;

    let hash = hash_blocking(b.password).await?;
    let id = random_hex(16);
    match s
        .db
        .create_user(&id, &email, &name, &hash, s.cfg.allow_signup)
    {
        Ok(first) => {
            if first {
                projects::adopt_legacy(&s, &id);
            }
            let c = start_session(&s, &id)?;
            let user = User { id, email, name };
            Ok(with_cookie(
                Json(json!({ "user": user })).into_response(),
                &c,
            ))
        }
        Err(CreateUserError::Closed) => Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Sign-ups are closed. Ask the administrator for an account.",
        )),
        Err(CreateUserError::EmailTaken) => Err(ApiError::new(
            StatusCode::CONFLICT,
            "That email is already registered.",
        )),
        Err(CreateUserError::Db(e)) => Err(db_err(e)),
    }
}

#[derive(Deserialize)]
struct LoginBody {
    email: String,
    password: String,
}

async fn login(
    State(s): State<Shared>,
    Client(ip): Client,
    Json(b): Json<LoginBody>,
) -> Result<Response, ApiError> {
    let email = b.email.trim().to_lowercase();
    let ek = format!("e:{email}");
    let ik = format!("i:{ip}");
    if let Some(w) = s.limiter.blocked(&ek).or_else(|| s.limiter.blocked(&ik)) {
        return Err(too_many(w));
    }

    let wrong = || ApiError::new(StatusCode::UNAUTHORIZED, "Incorrect email or password.");
    if email.len() > 254 || b.password.len() > 1024 {
        return Err(wrong());
    }

    let found = s.db.user_by_email(&email).map_err(db_err)?;
    let (user, hash) = match found {
        Some((u, h)) => (Some(u), h),
        None => (None, dummy_hash().to_string()),
    };
    let pw = b.password;
    let ok = tokio::task::spawn_blocking(move || verify_password(&pw, &hash))
        .await
        .unwrap_or(false);

    match (ok, user) {
        (true, Some(u)) => {
            s.limiter.clear(&ek);
            let c = start_session(&s, &u.id)?;
            Ok(with_cookie(Json(json!({ "user": u })).into_response(), &c))
        }
        _ => {
            s.limiter.fail(&ek, 5, 900, 900);
            s.limiter.fail(&ik, 30, 900, 900);
            Err(wrong())
        }
    }
}

async fn logout(State(s): State<Shared>, Auth(_, th): Auth) -> Result<Response, ApiError> {
    s.db.delete_session(&th).map_err(db_err)?;
    Ok(with_cookie(
        StatusCode::NO_CONTENT.into_response(),
        &cookie("", 0, s.cfg.cookie_secure),
    ))
}

#[derive(Deserialize)]
struct NameBody {
    name: String,
}

async fn update_account(
    State(s): State<Shared>,
    Auth(u, _): Auth,
    Json(b): Json<NameBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let name = projects::clean_name(&b.name, 60)
        .ok_or_else(|| bad("Enter a name (up to 60 characters)."))?;
    s.db.set_name(&u.id, &name).map_err(db_err)?;
    Ok(Json(
        json!({ "user": User { id: u.id, email: u.email, name } }),
    ))
}

#[derive(Deserialize)]
struct PasswordBody {
    current: String,
    new: String,
}

async fn change_password(
    State(s): State<Shared>,
    Auth(u, th): Auth,
    Json(b): Json<PasswordBody>,
) -> Result<Response, ApiError> {
    let key = format!("p:{}", u.id);
    if let Some(w) = s.limiter.blocked(&key) {
        return Err(too_many(w));
    }
    check_password(&b.new, &u.email)?;

    let hash = s.db.user_hash(&u.id).map_err(db_err)?.ok_or_else(unauth)?;
    let current = b.current;
    let ok = tokio::task::spawn_blocking(move || verify_password(&current, &hash))
        .await
        .unwrap_or(false);
    if !ok {
        s.limiter.fail(&key, 5, 900, 900);
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Current password is incorrect.",
        ));
    }
    s.limiter.clear(&key);

    let new_hash = hash_blocking(b.new).await?;
    s.db.set_password(&u.id, &new_hash).map_err(db_err)?;
    s.db.delete_other_sessions(&u.id, &th).map_err(db_err)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
