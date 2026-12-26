//! Git history through the `git` CLI. One repository at the project root.
//!
//! Everything here is blocking; the API calls it from spawn_blocking.
//! A process-wide lock keeps two git commands from fighting over index.lock.

use serde::Serialize;
use std::{
    fmt, fs, io,
    path::Path,
    process::{Command, Stdio},
    sync::{Mutex, MutexGuard},
};

static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|p| p.into_inner())
}

/// Patches larger than this are cut off.
const MAX_PATCH: usize = 400_000;

/// Pathspec that hides the root `.gitignore` (older projects have one) from
/// status, file lists and diffs. It stays in old commits and on disk.
const HIDDEN: &str = ":(exclude).gitignore";

/// Ignore rules live in .git/info/exclude, so no file appears in the project folder.
const BASE_EXCLUDES: &str = "\
# LaTeX build output (managed by the editor; rewritten automatically)
*.aux
*.log
*.fls
*.fdb_latexmk
*.out
*.toc
*.lof
*.lot
*.bbl
*.blg
*.bcf
*.run.xml
*.synctex.gz
*.nav
*.snm
*.vrb
*.xdv
*.idx
*.ind
*.ilg

# Compiled PDFs of the documents in this project
/main.pdf
";

#[derive(Debug)]
pub enum GitError {
    NotInstalled,
    BadRevision,
    NothingToCommit,
    EmptyMessage,
    NotInCommit(String),
    Failed(String),
    Io(io::Error),
}

impl fmt::Display for GitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GitError::NotInstalled => write!(f, "git is not installed or not on PATH"),
            GitError::BadRevision => write!(f, "not a valid version id"),
            GitError::NothingToCommit => write!(f, "nothing to commit"),
            GitError::EmptyMessage => write!(f, "commit message is empty"),
            GitError::NotInCommit(p) => write!(f, "{p} does not exist in that version"),
            GitError::Failed(m) => write!(f, "git failed: {m}"),
            GitError::Io(e) => write!(f, "io error: {e}"),
        }
    }
}

impl std::error::Error for GitError {}

impl From<io::Error> for GitError {
    fn from(e: io::Error) -> Self {
        GitError::Io(e)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Change {
    pub path: String,
    /// "added", "modified" or "deleted".
    pub status: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct Commit {
    pub hash: String,
    pub short: String,
    /// Strict ISO 8601, e.g. 2026-12-20T21:00:00+02:00.
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Serialize)]
pub struct Diff {
    pub files: Vec<Change>,
    pub patch: String,
    pub truncated: bool,
}

// ---------- plumbing ----------

/// Run git in `root` and return stdout. Non-zero exit becomes `Failed(stderr)`.
fn git(root: &Path, args: &[&str]) -> Result<Vec<u8>, GitError> {
    let out = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=LaTeX Editor",
            "-c",
            "user.email=editor@localhost",
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.safecrlf=false",
            "-c",
            "core.quotepath=off",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "safe.directory=*",
        ])
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                GitError::NotInstalled
            } else {
                GitError::Io(e)
            }
        })?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(GitError::Failed(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ))
    }
}

/// Escape characters that are special in ignore patterns.
fn escape_pattern(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for (i, c) in s.chars().enumerate() {
        if matches!(c, '\\' | '[' | ']' | '*' | '?') || (i == 0 && matches!(c, '!' | '#')) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Write .git/info/exclude: the base rules plus `/<name>.pdf` for every top-level
/// .tex file, so each document's PDF is ignored without any manual editing.
/// Only rewrites the file when the content changes.
fn write_excludes(root: &Path) -> Result<(), GitError> {
    let mut text = BASE_EXCLUDES.to_string();

    let mut stems: Vec<String> = fs::read_dir(root)?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.strip_suffix(".tex")
                .filter(|s| !s.is_empty() && !s.contains('\n'))
                .map(str::to_string)
        })
        .collect();
    stems.sort();
    for stem in stems {
        text.push_str(&format!("/{}.pdf\n", escape_pattern(&stem)));
    }

    let dir = root.join(".git").join("info");
    fs::create_dir_all(&dir)?;
    let file = dir.join("exclude");
    if fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
        fs::write(file, text)?;
    }
    Ok(())
}

/// Create the repo on first use and refresh the ignore rules. We test for `.git` in
/// the project root itself, not `rev-parse`, so a repo in some parent folder is
/// never picked up by accident.
fn ensure_repo(root: &Path) -> Result<(), GitError> {
    if !root.join(".git").exists() {
        git(root, &["init"])?;
    }
    write_excludes(root)
}

fn has_head(root: &Path) -> bool {
    git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok()
}

/// Only hex ids, so user input can never be read as an option or a ref name.
fn check_rev(rev: &str) -> Result<(), GitError> {
    if (7..=40).contains(&rev.len()) && rev.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(GitError::BadRevision)
    }
}

fn verify_commit(root: &Path, rev: &str) -> Result<(), GitError> {
    check_rev(rev)?;
    git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{rev}^{{commit}}"),
        ],
    )
    .map(|_| ())
    .map_err(|e| match e {
        GitError::Failed(_) => GitError::BadRevision,
        other => other,
    })
}

fn parse_status(raw: &[u8]) -> Vec<Change> {
    let mut out = Vec::new();
    let mut parts = raw.split(|b| *b == 0).filter(|p| !p.is_empty());
    while let Some(entry) = parts.next() {
        if entry.len() < 4 {
            continue;
        }
        let (x, y) = (entry[0], entry[1]);
        let path = String::from_utf8_lossy(&entry[3..]).into_owned();
        if x == b'R' || x == b'C' {
            parts.next(); // original path of a rename/copy
        }
        let status = if x == b'?' || x == b'A' || y == b'A' {
            "added"
        } else if x == b'D' || y == b'D' {
            "deleted"
        } else {
            "modified"
        };
        out.push(Change { path, status });
    }
    out
}

fn parse_name_status(raw: &[u8]) -> Vec<Change> {
    let mut out = Vec::new();
    let mut it = raw.split(|b| *b == 0).filter(|p| !p.is_empty());
    while let (Some(s), Some(p)) = (it.next(), it.next()) {
        let status = match s.first() {
            Some(b'A') => "added",
            Some(b'D') => "deleted",
            _ => "modified",
        };
        out.push(Change {
            path: String::from_utf8_lossy(p).into_owned(),
            status,
        });
    }
    out
}

fn patch_text(raw: Vec<u8>) -> (String, bool) {
    if raw.len() > MAX_PATCH {
        (
            String::from_utf8_lossy(&raw[..MAX_PATCH]).into_owned(),
            true,
        )
    } else {
        (String::from_utf8_lossy(&raw).into_owned(), false)
    }
}

fn status_inner(root: &Path) -> Result<Vec<Change>, GitError> {
    let raw = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "-uall",
            "--no-renames",
            "--",
            HIDDEN,
        ],
    )?;
    Ok(parse_status(&raw))
}

fn log_inner(root: &Path, limit: usize) -> Result<Vec<Commit>, GitError> {
    if !has_head(root) {
        return Ok(Vec::new());
    }
    let out = git(
        root,
        &[
            "log",
            "-z",
            "--no-color",
            &format!("--max-count={limit}"),
            "--format=%H%x1f%h%x1f%aI%x1f%s",
        ],
    )?;
    Ok(out
        .split(|b| *b == 0)
        .filter(|r| !r.is_empty())
        .filter_map(|rec| {
            let s = String::from_utf8_lossy(rec);
            let mut f = s.splitn(4, '\x1f');
            Some(Commit {
                hash: f.next()?.to_string(),
                short: f.next()?.to_string(),
                date: f.next()?.to_string(),
                subject: f.next()?.to_string(),
            })
        })
        .collect())
}

/// Stage everything and commit if anything changed. Returns whether a commit was made.
fn commit_all(root: &Path, message: &str) -> Result<bool, GitError> {
    git(root, &["add", "-A"])?;
    if status_inner(root)?.is_empty() {
        return Ok(false);
    }
    git(root, &["commit", "--no-verify", "-m", message])?;
    Ok(true)
}

// ---------- public API ----------

pub fn status(root: &Path) -> Result<Vec<Change>, GitError> {
    let _g = lock();
    ensure_repo(root)?;
    status_inner(root)
}

pub fn log(root: &Path, limit: usize) -> Result<Vec<Commit>, GitError> {
    let _g = lock();
    ensure_repo(root)?;
    log_inner(root, limit)
}

/// What one commit changed, compared with its parent.
pub fn show(root: &Path, rev: &str) -> Result<Diff, GitError> {
    check_rev(rev)?;
    let _g = lock();
    ensure_repo(root)?;
    verify_commit(root, rev)?;
    let names = git(
        root,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-z",
            "--root",
            "--no-renames",
            rev,
            "--",
            HIDDEN,
        ],
    )?;
    let raw = git(
        root,
        &[
            "show",
            "--no-color",
            "--no-renames",
            "--format=",
            rev,
            "--",
            HIDDEN,
        ],
    )?;
    let (patch, truncated) = patch_text(raw);
    Ok(Diff {
        files: parse_name_status(&names),
        patch,
        truncated,
    })
}

/// Uncommitted changes (new files included) compared with the last commit.
/// This stages everything, which is harmless: commit stages everything anyway.
pub fn working_diff(root: &Path) -> Result<Diff, GitError> {
    let _g = lock();
    ensure_repo(root)?;
    git(root, &["add", "-A"])?;
    let raw = git(
        root,
        &[
            "diff",
            "--cached",
            "--no-color",
            "--no-renames",
            "--",
            HIDDEN,
        ],
    )?;
    let (patch, truncated) = patch_text(raw);
    Ok(Diff {
        files: status_inner(root)?,
        patch,
        truncated,
    })
}

pub fn commit(root: &Path, message: &str) -> Result<Commit, GitError> {
    let cleaned: String = message.chars().filter(|c| *c != '\0').take(5000).collect();
    let msg = cleaned.trim();
    if msg.is_empty() {
        return Err(GitError::EmptyMessage);
    }
    let _g = lock();
    ensure_repo(root)?;
    if !commit_all(root, msg)? {
        return Err(GitError::NothingToCommit);
    }
    log_inner(root, 1)?
        .into_iter()
        .next()
        .ok_or_else(|| GitError::Failed("commit was created but could not be read back".into()))
}

/// Restore the whole project (`path` = None) or one file to how it was at `rev`.
///
/// Uncommitted work is committed first as "Auto-save before restore", so nothing is lost.
/// A whole-project restore is committed as "Restore to <id>"; a single-file restore
/// is left as an uncommitted change.
pub fn restore(root: &Path, rev: &str, path: Option<&str>) -> Result<(), GitError> {
    check_rev(rev)?;
    let _g = lock();
    ensure_repo(root)?;
    verify_commit(root, rev)?;

    commit_all(root, "Auto-save before restore")?;

    match path {
        Some(p) => {
            git(root, &["cat-file", "-e", &format!("{rev}:{p}")]).map_err(|e| match e {
                GitError::Failed(_) => GitError::NotInCommit(p.to_string()),
                other => other,
            })?;
            git(root, &["checkout", rev, "--", p])?;
        }
        None => {
            // Files added since `rev` would survive a plain checkout, so remove them.
            let raw = git(
                root,
                &[
                    "diff",
                    "--name-only",
                    "-z",
                    "--diff-filter=A",
                    "--no-renames",
                    rev,
                    "HEAD",
                ],
            )?;
            let added: Vec<String> = raw
                .split(|b| *b == 0)
                .filter(|p| !p.is_empty())
                .map(|p| String::from_utf8_lossy(p).into_owned())
                .collect();
            for chunk in added.chunks(50) {
                let mut args: Vec<&str> = vec!["rm", "-f", "-q", "--"];
                args.extend(chunk.iter().map(String::as_str));
                git(root, &args)?;
            }
            git(root, &["checkout", rev, "--", "."])?;
            let short = &rev[..rev.len().min(7)];
            commit_all(root, &format!("Restore to {short}"))?;
        }
    }
    Ok(())
}
