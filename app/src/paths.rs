//! Safe mapping from user-supplied relative paths to files inside the project root.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq, Eq)]
pub enum PathError {
    Empty,
    Absolute,
    Traversal,
    Invalid,
    Reserved,
    Symlink,
    Io(io::ErrorKind),
}

impl fmt::Display for PathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PathError::Empty => write!(f, "path is empty"),
            PathError::Absolute => write!(f, "path must be relative"),
            PathError::Traversal => write!(f, "path must not contain . or .. components"),
            PathError::Invalid => write!(f, "path contains invalid characters or names"),
            PathError::Reserved => write!(f, "path is reserved"),
            PathError::Symlink => write!(f, "path passes through a symbolic link"),
            PathError::Io(k) => write!(f, "could not check path: {k}"),
        }
    }
}

impl std::error::Error for PathError {}

/// Characters rejected anywhere in a path (besides `/`, the only separator we accept).
/// Includes the characters Windows forbids, since the project may live on a Windows mount.
fn bad_char(c: char) -> bool {
    c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
}

/// Turn `user_path` (always `/`-separated, relative) into a full path under `root`.
///
/// Rejects: empty, absolute, `.`/`..`, empty components (`a//b`, trailing `/`),
/// backslashes, drive prefixes, control characters, components starting with `-`,
/// components with leading/trailing spaces or trailing dots, the `.git` directory,
/// and any path that passes through an existing symlink.
///
/// The path does not have to exist yet. Note this checks at one moment in time;
/// that is fine for a single-user app, but it is not a defence against a
/// concurrent attacker swapping in symlinks.
pub fn resolve(root: &Path, user_path: &str) -> Result<PathBuf, PathError> {
    if user_path.is_empty() {
        return Err(PathError::Empty);
    }
    if user_path.starts_with('/') {
        return Err(PathError::Absolute);
    }
    if user_path.chars().any(bad_char) {
        return Err(PathError::Invalid);
    }

    let parts: Vec<&str> = user_path.split('/').collect();
    for p in &parts {
        match *p {
            "" => return Err(PathError::Invalid),
            "." | ".." => return Err(PathError::Traversal),
            _ => {}
        }
        if p.starts_with('-') || p.starts_with(' ') || p.ends_with(' ') || p.ends_with('.') {
            return Err(PathError::Invalid);
        }
        if p.eq_ignore_ascii_case(".git") {
            return Err(PathError::Reserved);
        }
    }

    // Walk the components; refuse any existing symlink. Once a component
    // doesn't exist, nothing below it can be a symlink either.
    let mut cur = root.to_path_buf();
    let mut exists = true;
    for p in parts {
        cur.push(p);
        if exists {
            match std::fs::symlink_metadata(&cur) {
                Ok(m) if m.file_type().is_symlink() => return Err(PathError::Symlink),
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => exists = false,
                Err(e) => return Err(PathError::Io(e.kind())),
            }
        }
    }
    Ok(cur)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_normal_paths() {
        let d = tempfile::tempdir().unwrap();
        for p in [
            "main.tex",
            "chapters/intro.tex",
            "figs/my fig.png",
            "a.b/c.tex",
            ".gitignore",
            "new/dirs/not/created/yet.tex",
        ] {
            let r = resolve(d.path(), p).unwrap_or_else(|e| panic!("{p}: {e:?}"));
            assert!(r.starts_with(d.path()), "{p}");
        }
    }

    #[test]
    fn rejects_bad_paths() {
        let d = tempfile::tempdir().unwrap();
        let cases = [
            ("", PathError::Empty),
            ("/etc/passwd", PathError::Absolute),
            ("../x.tex", PathError::Traversal),
            ("a/../b.tex", PathError::Traversal),
            ("a/./b.tex", PathError::Traversal),
            ("a//b.tex", PathError::Invalid),
            ("a/", PathError::Invalid),
            ("a\\b.tex", PathError::Invalid),
            ("C:x.tex", PathError::Invalid),
            ("C:/x.tex", PathError::Invalid),
            ("a\0b.tex", PathError::Invalid),
            ("-rf", PathError::Invalid),
            ("a/-b.tex", PathError::Invalid),
            ("name.", PathError::Invalid),
            ("name ", PathError::Invalid),
            (".git/config", PathError::Reserved),
            (".GIT", PathError::Reserved),
            ("a/.git/x", PathError::Reserved),
        ];
        for (input, expected) in cases {
            assert_eq!(resolve(d.path(), input), Err(expected), "{input:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks() {
        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), project.path().join("link")).unwrap();
        assert_eq!(resolve(project.path(), "link"), Err(PathError::Symlink));
        assert_eq!(
            resolve(project.path(), "link/x.tex"),
            Err(PathError::Symlink)
        );
    }
}
