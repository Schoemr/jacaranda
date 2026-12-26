use latex_editor::api::{full_router, AppState};
use latex_editor::auth::{self, Config};
use latex_editor::db::Db;
use latex_editor::Runner;
use std::{net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

#[tokio::main]
async fn main() {
    // PROJECT_DIR is the old name of the data folder; the Docker image still sets it.
    let data = PathBuf::from(
        env("DATA_DIR")
            .or_else(|| env("PROJECT_DIR"))
            .unwrap_or_else(|| "data".into()),
    );
    std::fs::create_dir_all(data.join("projects")).expect("could not create the data folder");
    let data = std::path::absolute(&data).expect("bad data folder");

    // Localhost only by default. The Docker image sets BIND=0.0.0.0:3000.
    let addr = env("BIND").unwrap_or_else(|| "127.0.0.1:3000".into());

    let static_dir = env("STATIC_DIR").map(PathBuf::from);
    if let Some(dir) = &static_dir {
        if !dir.join("index.html").is_file() {
            panic!("STATIC_DIR {} has no index.html", dir.display());
        }
    }

    let mut cfg = Config::from_env();
    cfg.csp = static_dir.is_some() && env("CSP").as_deref() != Some("0");

    let db = Db::open(&data.join("jacaranda.db")).expect("could not open the database");
    auth::warm_up();

    let state = Arc::new(AppState {
        data: data.clone(),
        runner: Runner::from_env(),
        compile_lock: Default::default(),
        db,
        cfg: cfg.clone(),
        limiter: Default::default(),
    });

    match std::process::Command::new("git").arg("--version").output() {
        Ok(o) if o.status.success() => println!("{}", String::from_utf8_lossy(&o.stdout).trim()),
        _ => eprintln!("warning: git not found on PATH; version history will not work"),
    }

    // Drop expired sessions now and then.
    let st = state.clone();
    tokio::spawn(async move {
        loop {
            let _ = st.db.purge_sessions();
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });

    if let Some(dir) = &static_dir {
        println!("frontend: {}", dir.display());
    }
    let app = full_router(state.clone(), static_dir);

    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("could not bind {addr}: {e}"));
    println!("data: {}", data.display());
    println!(
        "sign-ups: {} | secure cookies: {} | trust proxy: {}",
        if cfg.allow_signup {
            "open"
        } else {
            "first account only"
        },
        cfg.cookie_secure,
        cfg.trust_proxy
    );
    println!("listening on http://{addr}");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .unwrap();
}
