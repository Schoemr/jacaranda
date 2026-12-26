//! Step 2: compile one .tex project with latexmk.
//! Step 3: file API (paths, files, api modules).
//! Step 5: git history (git, git_api modules).
//! Accounts and projects: auth, db, projects modules.
//! Missing packages: packages module.

pub mod api;
pub mod auth;
pub mod db;
pub mod files;
pub mod git;
pub mod git_api;
pub mod packages;
pub mod paths;
pub mod projects;

use std::fmt;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::process::Command;

#[derive(Debug, Clone)]
pub enum Runner {
    /// Call latexmk directly (inside the final image).
    Local,
    /// Wrap it in `docker run` (dev on a host machine).
    Docker { image: String },
}

impl Runner {
    /// LATEX_RUNNER=local -> direct. Anything else -> docker.
    /// LATEX_IMAGE overrides the image name.
    pub fn from_env() -> Self {
        match std::env::var("LATEX_RUNNER").as_deref() {
            Ok("local") => Runner::Local,
            _ => Runner::Docker {
                image: std::env::var("LATEX_IMAGE").unwrap_or_else(|_| "latex-editor:slim".into()),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Success,
    Failed,
    TimedOut,
}

#[derive(Debug)]
pub struct CompileResult {
    pub status: Status,
    pub exit_code: Option<i32>,
    /// Only set on Success. nonstopmode writes a PDF even when there are errors.
    pub pdf: Option<PathBuf>,
    /// latexmk stdout + stderr.
    pub output: String,
    /// Contents of <main>.log (fresh from this run), for the step 4 error parser.
    pub tex_log: Option<String>,
    pub duration: Duration,
}

#[derive(Debug)]
pub enum CompileError {
    InvalidMainFile(String),
    BadProjectDir(PathBuf),
    Io(std::io::Error),
}

impl fmt::Display for CompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CompileError::InvalidMainFile(n) => write!(f, "invalid main file name: {n:?}"),
            CompileError::BadProjectDir(p) => write!(f, "not a directory: {}", p.display()),
            CompileError::Io(e) => write!(f, "could not run compiler: {e}"),
        }
    }
}

impl std::error::Error for CompileError {}

impl From<std::io::Error> for CompileError {
    fn from(e: std::io::Error) -> Self {
        CompileError::Io(e)
    }
}

/// Minimal check; the API also runs the name through paths::resolve.
fn validate_main_file(name: &str) -> Result<(), CompileError> {
    let p = Path::new(name);
    let ok = p.extension().is_some_and(|e| e == "tex")
        && !name.contains(['\\', ':', '\0'])
        && p.components().all(|c| match c {
            Component::Normal(s) => !s.to_string_lossy().starts_with('-'),
            _ => false,
        });
    if ok {
        Ok(())
    } else {
        Err(CompileError::InvalidMainFile(name.to_string()))
    }
}

pub async fn compile(
    runner: &Runner,
    project_dir: &Path,
    main_file: &str,
    timeout: Duration,
) -> Result<CompileResult, CompileError> {
    validate_main_file(main_file)?;

    // `absolute`, not `canonicalize`: on Windows canonicalize adds a \\?\ prefix
    // that Docker can't parse.
    let dir = std::path::absolute(project_dir)?;
    if !dir.is_dir() {
        return Err(CompileError::BadProjectDir(dir));
    }

    let secs = timeout.as_secs().max(1).to_string();
    let tool_args = [
        "--kill-after=5",
        secs.as_str(),
        "latexmk",
        "-g",
        "-pdf",
        "-interaction=nonstopmode",
        "-file-line-error",
        main_file,
    ];

    let mut cmd = match runner {
        Runner::Local => {
            let mut c = Command::new("timeout");
            c.args(tool_args).current_dir(&dir);
            c
        }
        Runner::Docker { image } => {
            let mut c = Command::new("docker");
            c.args(["run", "--rm", "-v"])
                .arg(format!("{}:/work", dir.display()))
                .arg(image)
                .arg("timeout")
                .args(tool_args);
            c
        }
    };
    cmd.stdin(Stdio::null()).kill_on_drop(true);

    // Remove any stale log so we never report a previous run's log.
    let base = dir.join(main_file);
    let log_path = base.with_extension("log");
    let _ = tokio::fs::remove_file(&log_path).await;

    let started = Instant::now();
    let run = tokio::time::timeout(timeout + Duration::from_secs(20), cmd.output()).await;
    let duration = started.elapsed();

    let output = match run {
        Ok(res) => res?,
        // Backstop fired: dropping the future killed the child process.
        Err(_) => {
            return Ok(CompileResult {
                status: Status::TimedOut,
                exit_code: None,
                pdf: None,
                output: "compiler did not respond and was killed".into(),
                tex_log: None,
                duration,
            })
        }
    };

    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));

    let exit_code = output.status.code();
    let status = match exit_code {
        Some(0) => Status::Success,
        // 124 = `timeout` expired, 137 = it had to SIGKILL
        Some(124) | Some(137) => Status::TimedOut,
        _ => Status::Failed,
    };

    let pdf_path = base.with_extension("pdf");
    let pdf = (status == Status::Success && pdf_path.is_file()).then_some(pdf_path);

    let tex_log = if status == Status::TimedOut {
        None
    } else {
        tokio::fs::read(&log_path)
            .await
            .ok()
            .map(|b| String::from_utf8_lossy(&b).into_owned())
    };

    Ok(CompileResult {
        status,
        exit_code,
        pdf,
        output: text,
        tex_log,
        duration,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_and_nested() {
        for n in ["main.tex", "chapters/intro.tex"] {
            assert!(validate_main_file(n).is_ok(), "{n}");
        }
    }

    #[test]
    fn rejects_bad_names() {
        for n in [
            "",
            "main",
            "main.txt",
            "../x.tex",
            "/etc/x.tex",
            "-evil.tex",
            "a/-b.tex",
            "a\\b.tex",
            "C:x.tex",
            "a/../b.tex",
        ] {
            assert!(validate_main_file(n).is_err(), "{n}");
        }
    }
}
