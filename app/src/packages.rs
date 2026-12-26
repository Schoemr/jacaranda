//! Missing TeX Live packages. Finds the files a project needs that the install lacks,
//! looks up which TeX Live package provides each one, and installs them with
//! `tlmgr --usermode` into TEXMFHOME (kept in the data volume, so it survives rebuilds).
//!
//! Only works when LaTeX runs inside this container (LATEX_RUNNER=local) and TEXMFHOME is set.

use crate::{
    api::{bad, ApiError, Shared},
    files,
    projects::Proj,
    Runner,
};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const MAX_FILES: usize = 150;
const MAX_OUTPUT: usize = 20_000;

pub fn router(state: Shared) -> Router {
    Router::new()
        .route("/api/projects/{pid}/packages/check", post(check))
        .route("/api/projects/{pid}/packages/install", post(install))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(state)
}

// ---------- configuration ----------

/// Where user-mode packages go. Must be one plain absolute path.
fn texmf_home() -> Option<PathBuf> {
    std::env::var("TEXMFHOME")
        .ok()
        .filter(|v| Path::new(v).is_absolute() && !v.contains(['{', '}', ',', ':', ';']))
        .map(PathBuf::from)
}

fn supported(s: &Shared) -> bool {
    matches!(s.runner, Runner::Local) && texmf_home().is_some()
}

// ---------- names ----------

/// Package and file names: letters, digits and `_ . + -`, starting with a letter or digit.
fn valid_stem(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'+' | b'-'))
}

const EXT: &[&str] = &[
    "sty", "cls", "clo", "def", "cfg", "bst", "bbx", "cbx", "lbx", "fd", "ldf",
];

/// A file we may look up in TeX Live. Plain .tex files are excluded (they are usually the
/// user's own), except the library files of TikZ and PGFPlots.
fn wanted_file(name: &str) -> bool {
    if !valid_stem(name) {
        return false;
    }
    let ext = name.rsplit('.').next().unwrap_or("");
    EXT.contains(&ext)
        || (ext == "tex"
            && ["tikzlibrary", "pgflibrary", "pgfplotslibrary"]
                .iter()
                .any(|p| name.starts_with(p)))
}

// ---------- reading the sources ----------

/// The text before the first unescaped `%`.
fn strip_comment(line: &str) -> &str {
    let b = line.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'%' => return &line[..i],
            _ => i += 1,
        }
    }
    line
}

/// The comma-separated names in every `\cmd[options]{a,b,c}` of `text`.
fn args_of(text: &str, cmd: &str) -> Vec<String> {
    let pat = format!("\\{cmd}");
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find(&pat) {
        let after = &rest[i + pat.len()..];
        rest = after;
        // `\usepackagefoo` is a different command.
        if after
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
        {
            continue;
        }
        let mut s = after.trim_start();
        if s.starts_with('[') {
            match s.find(']') {
                Some(j) => s = s[j + 1..].trim_start(),
                None => continue,
            }
        }
        if let Some(body) = s.strip_prefix('{') {
            if let Some(j) = body.find('}') {
                out.extend(
                    body[..j]
                        .split(',')
                        .map(|x| x.trim().to_string())
                        .filter(|x| !x.is_empty()),
                );
            }
        }
    }
    out
}

/// (command, file name prefix, file name suffix)
const NEED: &[(&str, &str, &str)] = &[
    ("usepackage", "", ".sty"),
    ("RequirePackage", "", ".sty"),
    ("documentclass", "", ".cls"),
    ("LoadClass", "", ".cls"),
    ("usetikzlibrary", "tikzlibrary", ".code.tex"),
    ("usepgfplotslibrary", "pgfplotslibrary", ".code.tex"),
    ("bibliographystyle", "", ".bst"),
];

/// Every TeX Live file the project's sources ask for.
fn needed_files(root: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let Ok(list) = files::list(root) else {
        return out;
    };
    for e in list
        .iter()
        .filter(|e| e.kind == "file" && e.text && e.size < 1_000_000)
        .take(300)
    {
        let lower = e.path.to_ascii_lowercase();
        if !(lower.ends_with(".tex") || lower.ends_with(".sty") || lower.ends_with(".cls")) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(root.join(&e.path)) else {
            continue;
        };
        let clean = text
            .lines()
            .map(strip_comment)
            .collect::<Vec<_>>()
            .join("\n");
        for (cmd, pre, suf) in NEED {
            for a in args_of(&clean, cmd) {
                let f = format!("{pre}{a}{suf}");
                if wanted_file(&f) {
                    out.insert(f);
                }
            }
        }
    }
    out
}

/// File names from "File `x.sty' not found" in a LaTeX log.
fn log_missing(log: &str) -> Vec<String> {
    const MARK: &str = "File `";
    let mut out = Vec::new();
    let mut rest = log;
    while let Some(i) = rest.find(MARK) {
        let after = &rest[i + MARK.len()..];
        rest = after;
        if let Some(j) = after.find('\'') {
            if after[j..].starts_with("' not found") && wanted_file(&after[..j]) {
                out.push(after[..j].to_string());
            }
        }
    }
    out
}

// ---------- running tools ----------

struct Out {
    ok: bool,
    stdout: String,
    stderr: String,
}

fn run(mut cmd: Command) -> Result<Out, String> {
    let o = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("could not run {:?}: {e}", cmd.get_program()))?;
    Ok(Out {
        ok: o.status.success(),
        stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
    })
}

fn tail(s: &str, max: usize) -> String {
    let t = s.trim();
    let n = t.chars().count();
    if n <= max {
        t.to_string()
    } else {
        t.chars().skip(n - max).collect()
    }
}

/// `timeout <secs> tlmgr [--repository <TL_REPO>] <args>`
fn tlmgr(secs: &str, usermode: bool, args: &[&str]) -> Command {
    let mut c = Command::new("timeout");
    c.args(["--kill-after=5", secs, "tlmgr"]);
    if usermode {
        c.arg("--usermode");
    }
    if let Ok(r) = std::env::var("TL_REPO") {
        if !r.is_empty() {
            c.args(["--repository", r.as_str()]);
        }
    }
    c.args(args);
    c
}

/// Can kpsewhich find `file` from the project folder? Err means kpsewhich isn't available.
fn found(root: &Path, file: &str) -> Result<bool, ()> {
    match Command::new("kpsewhich")
        .arg(file)
        .current_dir(root)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        Ok(o) => Ok(!String::from_utf8_lossy(&o.stdout).trim().is_empty()),
        Err(_) => Err(()),
    }
}

/// (package, file path) pairs from `tlmgr search --file` output:
///     tikz-cd:
///         texmf-dist/tex/latex/tikz-cd/tikz-cd.sty
fn parse_search(out: &str) -> Vec<(String, String)> {
    let mut res = Vec::new();
    let mut pkg: Option<&str> = None;
    for line in out.lines() {
        if line.starts_with(char::is_whitespace) {
            if let Some(p) = pkg {
                res.push((p.to_string(), line.trim().to_string()));
            }
        } else if let Some(name) = line.strip_suffix(':') {
            pkg = valid_stem(name).then_some(name);
        }
    }
    res
}

/// The package that provides `file`: not a doc or source copy, not a platform variant.
fn pick(file: &str, hits: &[(String, String)]) -> Option<String> {
    let mut best: Option<(u8, &str)> = None;
    for (pkg, path) in hits {
        if pkg.contains('.') || path.rsplit('/').next() != Some(file) {
            continue;
        }
        if path.contains("/doc/") || path.contains("/source/") {
            continue;
        }
        let rank = if path.starts_with("texmf-dist/tex/") {
            0
        } else {
            1
        };
        if best.is_none_or(|(r, _)| rank < r) {
            best = Some((rank, pkg.as_str()));
        }
    }
    best.map(|(_, p)| p.to_string())
}

// ---------- check ----------

#[derive(Deserialize, Default)]
struct CheckReq {
    log: Option<String>,
}

#[derive(Serialize)]
struct Missing {
    file: String,
    package: Option<String>,
}

#[derive(Serialize, Default)]
struct CheckResp {
    supported: bool,
    missing: Vec<Missing>,
    /// The packages to install (unique, sorted).
    packages: Vec<String>,
    note: Option<String>,
}

fn unresolved(files: Vec<String>) -> Vec<Missing> {
    files
        .into_iter()
        .map(|file| Missing {
            file,
            package: None,
        })
        .collect()
}

fn check_blocking(root: &Path, log: &str) -> CheckResp {
    let mut wanted = needed_files(root);
    wanted.extend(log_missing(log));

    let mut missing: Vec<String> = Vec::new();
    for f in wanted.iter().take(MAX_FILES) {
        match found(root, f) {
            Ok(true) => {}
            Ok(false) => missing.push(f.clone()),
            Err(()) => return CheckResp::default(), // kpsewhich isn't here: not supported
        }
    }
    if missing.is_empty() {
        return CheckResp {
            supported: true,
            ..Default::default()
        };
    }

    let alt: Vec<String> = missing
        .iter()
        .map(|f| f.replace('.', "\\.").replace('+', "\\+"))
        .collect();
    let re = format!("/({})$", alt.join("|"));
    let hits = match run(tlmgr(
        "120",
        false,
        &["search", "--global", "--file", re.as_str()],
    )) {
        Ok(o) if o.ok => parse_search(&o.stdout),
        Ok(o) => {
            return CheckResp {
                supported: true,
                missing: unresolved(missing),
                note: Some(format!(
                    "Could not look the files up in TeX Live: {}",
                    tail(&o.stderr, 300)
                )),
                ..Default::default()
            }
        }
        Err(e) => {
            return CheckResp {
                supported: true,
                missing: unresolved(missing),
                note: Some(e),
                ..Default::default()
            }
        }
    };

    let mut packages = BTreeSet::new();
    let missing: Vec<Missing> = missing
        .into_iter()
        .map(|file| {
            let package = pick(&file, &hits);
            if let Some(p) = &package {
                packages.insert(p.clone());
            }
            Missing { file, package }
        })
        .collect();
    CheckResp {
        supported: true,
        missing,
        packages: packages.into_iter().collect(),
        note: None,
    }
}

async fn check(
    State(s): State<Shared>,
    p: Proj,
    body: Option<Json<CheckReq>>,
) -> Result<Json<CheckResp>, ApiError> {
    if !supported(&s) {
        return Ok(Json(CheckResp::default()));
    }
    let log = body.and_then(|Json(b)| b.log).unwrap_or_default();
    let root = p.root.clone();
    let resp = tokio::task::spawn_blocking(move || check_blocking(&root, &log))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Package check failed."))?;
    Ok(Json(resp))
}

// ---------- install ----------

#[derive(Deserialize)]
struct InstallReq {
    packages: Vec<String>,
}

#[derive(Serialize)]
struct InstallResp {
    ok: bool,
    output: String,
}

fn install_blocking(home: &Path, names: &[String]) -> InstallResp {
    let fail = |m: String| InstallResp {
        ok: false,
        output: tail(&m, MAX_OUTPUT),
    };
    let mut log = String::new();

    // First use: create the user tree.
    if !home.join("tlpkg").join("texlive.tlpdb").is_file() {
        if let Err(e) = std::fs::create_dir_all(home) {
            return fail(format!("Could not create {}: {e}", home.display()));
        }
        match run(tlmgr("120", true, &["init-usertree"])) {
            Ok(o) => {
                log.push_str(&o.stdout);
                log.push_str(&o.stderr);
                if !o.ok {
                    return fail(log);
                }
            }
            Err(e) => return fail(e),
        }
    }

    let mut args: Vec<&str> = vec!["install"];
    args.extend(names.iter().map(String::as_str));
    match run(tlmgr("900", true, &args)) {
        Ok(o) => {
            log.push_str(&o.stdout);
            log.push_str(&o.stderr);
            let ok = o.ok && !log.contains("not present in repository");
            InstallResp {
                ok,
                output: tail(&log, MAX_OUTPUT),
            }
        }
        Err(e) => fail(e),
    }
}

async fn install(
    State(s): State<Shared>,
    _p: Proj,
    Json(b): Json<InstallReq>,
) -> Result<Json<InstallResp>, ApiError> {
    let Some(home) = texmf_home().filter(|_| matches!(s.runner, Runner::Local)) else {
        return Err(ApiError::new(
            StatusCode::NOT_IMPLEMENTED,
            "Installing packages is only available in the Docker deployment.",
        ));
    };
    let mut names = b.packages;
    names.sort();
    names.dedup();
    if names.is_empty() || names.len() > 60 {
        return Err(bad("Choose between 1 and 60 packages."));
    }
    if names
        .iter()
        .any(|n| !valid_stem(n) || n.starts_with("scheme-") || n.starts_with("collection-"))
    {
        return Err(bad("Invalid package name."));
    }

    let _g = s.compile_lock.lock().await; // not while latexmk is running
    let out = tokio::task::spawn_blocking(move || install_blocking(&home, &names))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Install failed."))?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_package_arguments() {
        let t = "\\usepackage[a=b]{amsmath, tikz}\n\\usepackage {graphicx}";
        assert_eq!(
            args_of(t, "usepackage"),
            vec!["amsmath", "tikz", "graphicx"]
        );
        assert!(args_of("\\usepackagefoo{x}", "usepackage").is_empty());
    }

    #[test]
    fn comments_are_ignored() {
        assert_eq!(strip_comment("a % b"), "a ");
        assert_eq!(strip_comment("50\\% off"), "50\\% off");
    }

    #[test]
    fn only_real_library_files_are_wanted() {
        assert!(wanted_file("tikz-cd.sty"));
        assert!(wanted_file("tikzlibraryarrows.meta.code.tex"));
        assert!(!wanted_file("chapter2.tex"));
        assert!(!wanted_file("../x.sty"));
        assert!(!wanted_file("-x.sty"));
    }

    #[test]
    fn finds_files_in_a_latex_log() {
        let log = "! LaTeX Error: File `tikz-cd.sty' not found.\n! LaTeX Error: File `chapter2.tex' not found.";
        assert_eq!(log_missing(log), vec!["tikz-cd.sty"]);
    }

    #[test]
    fn picks_the_package_that_provides_a_file() {
        let out = "tlmgr: package repository https://example.org\n\
                   tikz-cd:\n\ttexmf-dist/tex/latex/tikz-cd/tikz-cd.sty\n\
                   tikz-cd.doc:\n\ttexmf-dist/doc/latex/tikz-cd/tikz-cd.sty\n";
        let hits = parse_search(out);
        assert_eq!(pick("tikz-cd.sty", &hits).as_deref(), Some("tikz-cd"));
        assert_eq!(pick("other.sty", &hits), None);
    }
}
