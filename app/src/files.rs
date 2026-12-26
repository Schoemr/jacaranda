//! Listing the project tree and deciding which files the editor may read/write as text.

use serde::Serialize;
use std::{fs, io, path::Path};

const TEXT_EXTENSIONS: &[&str] = &[
    "tex", "bib", "sty", "cls", "bst", "bbx", "cbx", "lbx", "def", "clo", "cfg", "dtx", "ltx",
    "ins", "tikz", "txt", "md", "csv", "tsv", "json", "yaml", "yml", "toml",
];

/// Text if the extension is a known text type, or there is no extension at all
/// (`.gitignore`, `latexmkrc`, `Makefile`). Everything else (png, pdf, ...) is binary.
pub fn is_text(path: &str) -> bool {
    match Path::new(path).extension().and_then(|e| e.to_str()) {
        None => true,
        Some(e) => TEXT_EXTENSIONS.iter().any(|t| e.eq_ignore_ascii_case(t)),
    }
}

#[derive(Debug, Serialize)]
pub struct Entry {
    /// `/`-separated path relative to the project root.
    pub path: String,
    /// "file" or "dir".
    pub kind: &'static str,
    pub size: u64,
    /// Whether the editor can open it.
    pub text: bool,
}

/// Flat, sorted list of everything in the project. Skips `.git` and symlinks.
/// The frontend builds the tree from the paths.
pub fn list(root: &Path) -> io::Result<Vec<Entry>> {
    let mut out = Vec::new();
    walk(root, "", &mut out)?;
    Ok(out)
}

fn walk(dir: &Path, prefix: &str, out: &mut Vec<Entry>) -> io::Result<()> {
    let mut items = fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?;
    items.sort_by_key(|e| e.file_name());
    for e in items {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.eq_ignore_ascii_case(".git") {
            continue;
        }
        let ft = e.file_type()?; // does not follow symlinks
        if ft.is_symlink() {
            continue;
        }
        let rel = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        if ft.is_dir() {
            out.push(Entry {
                path: rel.clone(),
                kind: "dir",
                size: 0,
                text: false,
            });
            walk(&e.path(), &rel, out)?;
        } else if ft.is_file() {
            out.push(Entry {
                size: e.metadata()?.len(),
                text: is_text(&rel),
                path: rel,
                kind: "file",
            });
        }
    }
    Ok(())
}
