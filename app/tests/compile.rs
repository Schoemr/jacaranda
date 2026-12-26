use latex_editor::{compile, Runner, Status};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};

static COUNTER: AtomicUsize = AtomicUsize::new(0);

/// Fresh, unique project dir under target/ with one fixture copied in as main.tex.
fn project(fixture: &str) -> PathBuf {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = root
        .join("target")
        .join("test-projects")
        .join(format!("{fixture}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    fs::copy(
        root.join("tests/fixtures").join(format!("{fixture}.tex")),
        dir.join("main.tex"),
    )
    .unwrap();
    dir
}

#[tokio::test]
#[ignore = "needs Docker and the latex-editor:slim image"]
async fn good_document_compiles() {
    let r = compile(
        &Runner::from_env(),
        &project("hello"),
        "main.tex",
        Duration::from_secs(120),
    )
    .await
    .unwrap();
    assert_eq!(r.status, Status::Success, "{}", r.output);
    assert!(r.pdf.unwrap().exists());
}

#[tokio::test]
#[ignore = "needs Docker and the latex-editor:slim image"]
async fn broken_document_fails_with_file_line_error() {
    let r = compile(
        &Runner::from_env(),
        &project("broken"),
        "main.tex",
        Duration::from_secs(120),
    )
    .await
    .unwrap();
    assert_eq!(r.status, Status::Failed);
    assert!(r.pdf.is_none());
    assert!(
        r.output.contains("main.tex:4: Undefined control sequence"),
        "{}",
        r.output
    );
    assert!(r.tex_log.is_some());
}

#[tokio::test]
#[ignore = "needs Docker and the latex-editor:slim image"]
async fn broken_document_reports_error_on_every_compile() {
    let dir = project("broken");
    for _ in 0..2 {
        let r = compile(
            &Runner::from_env(),
            &dir,
            "main.tex",
            Duration::from_secs(120),
        )
        .await
        .unwrap();
        assert_eq!(r.status, Status::Failed);
        assert!(
            r.tex_log.is_some(),
            "no log on repeat compile:\n{}",
            r.output
        );
        assert!(
            r.output.contains("main.tex:4: Undefined control sequence"),
            "{}",
            r.output
        );
    }
}

#[tokio::test]
#[ignore = "needs Docker and the latex-editor:slim image"]
async fn runaway_document_times_out() {
    let r = compile(
        &Runner::from_env(),
        &project("loop"),
        "main.tex",
        Duration::from_secs(3),
    )
    .await
    .unwrap();
    assert_eq!(r.status, Status::TimedOut, "{}", r.output);
    assert!(r.pdf.is_none());
}
