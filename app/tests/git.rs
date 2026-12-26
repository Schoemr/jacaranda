use latex_editor::git::{self, GitError};
use std::{fs, path::Path, process::Command};

fn have_git() -> bool {
    Command::new("git")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn write(root: &Path, name: &str, text: &str) {
    let p = root.join(name);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(p, text).unwrap();
}

fn read(root: &Path, name: &str) -> String {
    fs::read_to_string(root.join(name)).unwrap()
}

#[test]
fn commit_and_log() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();

    write(root, "main.tex", "one");
    let c1 = git::commit(root, "first").unwrap();
    assert_eq!(c1.subject, "first");
    assert!(git::status(root).unwrap().is_empty());

    write(root, "main.tex", "two");
    let ch = git::status(root).unwrap();
    assert_eq!(ch.len(), 1);
    assert_eq!(ch[0].path, "main.tex");
    assert_eq!(ch[0].status, "modified");

    git::commit(root, "second").unwrap();
    let log = git::log(root, 50).unwrap();
    assert_eq!(log.len(), 2);
    assert_eq!(log[0].subject, "second");
    assert_eq!(log[1].subject, "first");
}

#[test]
fn empty_and_repeated_commits_are_refused() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    write(root, "main.tex", "one");

    assert!(matches!(
        git::commit(root, "  "),
        Err(GitError::EmptyMessage)
    ));
    git::commit(root, "first").unwrap();
    assert!(matches!(
        git::commit(root, "again"),
        Err(GitError::NothingToCommit)
    ));
}

#[test]
fn build_output_is_ignored() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    write(root, "main.tex", "x");
    write(root, "main.aux", "x");
    write(root, "main.pdf", "x");
    write(root, "figs/plot.pdf", "x");

    let paths: Vec<String> = git::status(root)
        .unwrap()
        .into_iter()
        .map(|c| c.path)
        .collect();
    assert!(paths.contains(&"main.tex".to_string()), "{paths:?}");
    assert!(paths.contains(&"figs/plot.pdf".to_string()), "{paths:?}");
    assert!(!paths.contains(&"main.aux".to_string()), "{paths:?}");
    assert!(!paths.contains(&"main.pdf".to_string()), "{paths:?}");
}

#[test]
fn show_and_working_diff() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();

    write(root, "a.tex", "one");
    let c1 = git::commit(root, "first").unwrap();
    write(root, "a.tex", "two");
    let c2 = git::commit(root, "second").unwrap();

    let first = git::show(root, &c1.hash).unwrap();
    assert!(first.patch.contains("+one"), "{}", first.patch);

    let second = git::show(root, &c2.hash).unwrap();
    assert!(second.patch.contains("-one") && second.patch.contains("+two"));
    assert_eq!(second.files.len(), 1);
    assert_eq!(second.files[0].path, "a.tex");

    write(root, "a.tex", "changed");
    write(root, "n.tex", "brand new");
    let wd = git::working_diff(root).unwrap();
    assert!(wd.patch.contains("+changed"), "{}", wd.patch);
    assert!(wd.patch.contains("n.tex"), "{}", wd.patch);
}

#[test]
fn restore_single_file() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();

    write(root, "a.tex", "one");
    let c1 = git::commit(root, "first").unwrap();
    write(root, "a.tex", "two");
    git::commit(root, "second").unwrap();

    git::restore(root, &c1.hash, Some("a.tex")).unwrap();
    assert_eq!(read(root, "a.tex"), "one");

    // A file that didn't exist in that version can't be restored from it.
    assert!(matches!(
        git::restore(root, &c1.hash, Some("nope.tex")),
        Err(GitError::NotInCommit(_))
    ));
}

#[test]
fn restore_project_removes_new_files_and_keeps_unsaved_work_in_history() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();

    write(root, "a.tex", "one");
    let c1 = git::commit(root, "first").unwrap();
    write(root, "a.tex", "two");
    write(root, "b.tex", "bee");
    git::commit(root, "second").unwrap();
    write(root, "a.tex", "unsaved");

    git::restore(root, &c1.hash, None).unwrap();

    assert_eq!(read(root, "a.tex"), "one");
    assert!(!root.join("b.tex").exists());

    let log = git::log(root, 50).unwrap();
    assert_eq!(log.len(), 4, "{log:?}");
    assert!(log[0].subject.starts_with("Restore to"));
    assert_eq!(log[1].subject, "Auto-save before restore");

    // The uncommitted edit survives in the safety commit.
    let safety = git::show(root, &log[1].hash).unwrap();
    assert!(safety.patch.contains("+unsaved"), "{}", safety.patch);
}

#[test]
fn bad_revisions_are_rejected() {
    if !have_git() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    write(root, "a.tex", "one");
    git::commit(root, "first").unwrap();

    for bad in [
        "",
        "--help",
        "../x",
        "HEAD",
        "abc",
        "zzzzzzz",
        "0000000000000000000000000000000000000000",
    ] {
        assert!(
            matches!(git::show(root, bad), Err(GitError::BadRevision)),
            "{bad:?}"
        );
        assert!(
            matches!(git::restore(root, bad, None), Err(GitError::BadRevision)),
            "{bad:?}"
        );
    }
}
