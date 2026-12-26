//! SQLite storage: users, sessions, projects and tags.

use rusqlite::{params, Connection, ErrorCode, OptionalExtension};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub struct Db(Mutex<Connection>);

#[derive(Debug, Clone, Serialize)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct ProjectRow {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub modified_at: i64,
    pub tags: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct TagRow {
    pub id: String,
    pub name: String,
    pub color: String,
}

pub enum CreateUserError {
    Closed,
    EmailTaken,
    Db(rusqlite::Error),
}

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);
CREATE TABLE IF NOT EXISTS tags(
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_tags(
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY(project_id, tag_id)
);
";

impl Db {
    pub fn open(path: &Path) -> rusqlite::Result<Db> {
        let c = Connection::open(path)?;
        c.execute_batch(SCHEMA)?;
        Ok(Db(Mutex::new(c)))
    }

    pub fn open_memory() -> rusqlite::Result<Db> {
        let c = Connection::open_in_memory()?;
        c.execute_batch(SCHEMA)?;
        Ok(Db(Mutex::new(c)))
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    // ---------- users ----------

    pub fn user_count(&self) -> rusqlite::Result<i64> {
        self.conn()
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
    }

    /// Creates the user. The count check and the insert happen under one lock, so two
    /// simultaneous first sign-ups can't both succeed. Returns whether this is the first user.
    pub fn create_user(
        &self,
        id: &str,
        email: &str,
        name: &str,
        hash: &str,
        allow_more: bool,
    ) -> Result<bool, CreateUserError> {
        let c = self.conn();
        let n: i64 = c
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
            .map_err(CreateUserError::Db)?;
        if n > 0 && !allow_more {
            return Err(CreateUserError::Closed);
        }
        match c.execute(
            "INSERT INTO users(id,email,name,pass_hash,created_at) VALUES(?1,?2,?3,?4,?5)",
            params![id, email, name, hash, now()],
        ) {
            Ok(_) => Ok(n == 0),
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == ErrorCode::ConstraintViolation =>
            {
                Err(CreateUserError::EmailTaken)
            }
            Err(e) => Err(CreateUserError::Db(e)),
        }
    }

    pub fn user_by_email(&self, email: &str) -> rusqlite::Result<Option<(User, String)>> {
        self.conn()
            .query_row(
                "SELECT id,email,name,pass_hash FROM users WHERE email=?1",
                [email],
                |r| {
                    Ok((
                        User {
                            id: r.get(0)?,
                            email: r.get(1)?,
                            name: r.get(2)?,
                        },
                        r.get::<_, String>(3)?,
                    ))
                },
            )
            .optional()
    }

    pub fn user_hash(&self, uid: &str) -> rusqlite::Result<Option<String>> {
        self.conn()
            .query_row("SELECT pass_hash FROM users WHERE id=?1", [uid], |r| {
                r.get(0)
            })
            .optional()
    }

    pub fn set_name(&self, uid: &str, name: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute("UPDATE users SET name=?1 WHERE id=?2", params![name, uid])
            .map(|_| ())
    }

    pub fn set_password(&self, uid: &str, hash: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "UPDATE users SET pass_hash=?1 WHERE id=?2",
                params![hash, uid],
            )
            .map(|_| ())
    }

    // ---------- sessions ----------

    pub fn create_session(
        &self,
        token_hash: &str,
        uid: &str,
        expires_at: i64,
    ) -> rusqlite::Result<()> {
        let n = now();
        self.conn()
            .execute(
                "INSERT INTO sessions(token_hash,user_id,created_at,last_seen,expires_at) VALUES(?1,?2,?3,?3,?4)",
                params![token_hash, uid, n, expires_at],
            )
            .map(|_| ())
    }

    /// The user for a valid session (not expired, not idle for longer than `idle` seconds).
    pub fn session_user(&self, token_hash: &str, idle: i64) -> rusqlite::Result<Option<User>> {
        let n = now();
        let c = self.conn();
        let row: Option<(User, i64)> = c
            .query_row(
                "SELECT u.id,u.email,u.name,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
                 WHERE s.token_hash=?1 AND s.expires_at>?2 AND s.last_seen>?3",
                params![token_hash, n, n - idle],
                |r| {
                    Ok((
                        User { id: r.get(0)?, email: r.get(1)?, name: r.get(2)? },
                        r.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        match row {
            Some((u, last)) => {
                if n - last > 300 {
                    c.execute(
                        "UPDATE sessions SET last_seen=?1 WHERE token_hash=?2",
                        params![n, token_hash],
                    )?;
                }
                Ok(Some(u))
            }
            None => Ok(None),
        }
    }

    pub fn delete_session(&self, token_hash: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute("DELETE FROM sessions WHERE token_hash=?1", [token_hash])
            .map(|_| ())
    }

    pub fn delete_other_sessions(&self, uid: &str, keep: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "DELETE FROM sessions WHERE user_id=?1 AND token_hash<>?2",
                params![uid, keep],
            )
            .map(|_| ())
    }

    pub fn purge_sessions(&self) -> rusqlite::Result<()> {
        self.conn()
            .execute("DELETE FROM sessions WHERE expires_at<=?1", [now()])
            .map(|_| ())
    }

    // ---------- projects ----------

    pub fn project_name(&self, pid: &str, uid: &str) -> rusqlite::Result<Option<String>> {
        self.conn()
            .query_row(
                "SELECT name FROM projects WHERE id=?1 AND owner_id=?2",
                params![pid, uid],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn count_projects(&self, uid: &str) -> rusqlite::Result<i64> {
        self.conn().query_row(
            "SELECT COUNT(*) FROM projects WHERE owner_id=?1",
            [uid],
            |r| r.get(0),
        )
    }

    pub fn create_project(&self, id: &str, uid: &str, name: &str) -> rusqlite::Result<()> {
        let n = now();
        self.conn()
            .execute(
                "INSERT INTO projects(id,owner_id,name,created_at,modified_at) VALUES(?1,?2,?3,?4,?4)",
                params![id, uid, name, n],
            )
            .map(|_| ())
    }

    pub fn list_projects(&self, uid: &str) -> rusqlite::Result<Vec<ProjectRow>> {
        let c = self.conn();
        let mut tags: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut st = c.prepare(
                "SELECT pt.project_id, pt.tag_id FROM project_tags pt
                 JOIN projects p ON p.id=pt.project_id WHERE p.owner_id=?1",
            )?;
            let rows = st.query_map([uid], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for r in rows {
                let (p, t) = r?;
                tags.entry(p).or_default().push(t);
            }
        }
        let mut st = c.prepare(
            "SELECT id,name,created_at,modified_at FROM projects WHERE owner_id=?1 ORDER BY modified_at DESC",
        )?;
        let rows = st.query_map([uid], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for r in rows {
            let (id, name, created_at, modified_at) = r?;
            let t = tags.remove(&id).unwrap_or_default();
            out.push(ProjectRow {
                id,
                name,
                created_at,
                modified_at,
                tags: t,
            });
        }
        Ok(out)
    }

    /// (id, name) of every project, most recently changed first.
    pub fn project_names(&self, uid: &str) -> rusqlite::Result<Vec<(String, String)>> {
        let c = self.conn();
        let mut st =
            c.prepare("SELECT id,name FROM projects WHERE owner_id=?1 ORDER BY modified_at DESC")?;
        let rows = st.query_map([uid], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        rows.collect()
    }

    /// The project of `uid` whose id starts with `prefix` (hex only; the caller checks).
    pub fn project_by_prefix(
        &self,
        prefix: &str,
        uid: &str,
    ) -> rusqlite::Result<Option<(String, String)>> {
        self.conn()
            .query_row(
                "SELECT id,name FROM projects WHERE owner_id=?1 AND id LIKE ?2 ORDER BY modified_at DESC LIMIT 1",
                params![uid, format!("{prefix}%")],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
    }

    pub fn rename_project(&self, pid: &str, uid: &str, name: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "UPDATE projects SET name=?1 WHERE id=?2 AND owner_id=?3",
                params![name, pid, uid],
            )
            .map(|_| ())
    }

    pub fn delete_project(&self, pid: &str, uid: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "DELETE FROM projects WHERE id=?1 AND owner_id=?2",
                params![pid, uid],
            )
            .map(|_| ())
    }

    pub fn touch_project(&self, pid: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "UPDATE projects SET modified_at=?1 WHERE id=?2",
                params![now(), pid],
            )
            .map(|_| ())
    }

    pub fn set_project_tags(
        &self,
        pid: &str,
        uid: &str,
        tag_ids: &[String],
    ) -> rusqlite::Result<()> {
        let c = self.conn();
        let tx = c.unchecked_transaction()?;
        tx.execute("DELETE FROM project_tags WHERE project_id=?1", [pid])?;
        for t in tag_ids {
            // Only tags that belong to this user can be attached.
            tx.execute(
                "INSERT OR IGNORE INTO project_tags(project_id,tag_id)
                 SELECT ?1, id FROM tags WHERE id=?2 AND owner_id=?3",
                params![pid, t, uid],
            )?;
        }
        tx.commit()
    }

    // ---------- tags ----------

    pub fn count_tags(&self, uid: &str) -> rusqlite::Result<i64> {
        self.conn()
            .query_row("SELECT COUNT(*) FROM tags WHERE owner_id=?1", [uid], |r| {
                r.get(0)
            })
    }

    pub fn create_tag(&self, id: &str, uid: &str, name: &str, color: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "INSERT INTO tags(id,owner_id,name,color) VALUES(?1,?2,?3,?4)",
                params![id, uid, name, color],
            )
            .map(|_| ())
    }

    pub fn list_tags(&self, uid: &str) -> rusqlite::Result<Vec<TagRow>> {
        let c = self.conn();
        let mut st = c.prepare(
            "SELECT id,name,color FROM tags WHERE owner_id=?1 ORDER BY name COLLATE NOCASE",
        )?;
        let rows = st.query_map([uid], |r| {
            Ok(TagRow {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
            })
        })?;
        rows.collect()
    }

    /// Returns how many rows changed (0 = not found).
    pub fn update_tag(
        &self,
        id: &str,
        uid: &str,
        name: &str,
        color: &str,
    ) -> rusqlite::Result<usize> {
        self.conn().execute(
            "UPDATE tags SET name=?1, color=?2 WHERE id=?3 AND owner_id=?4",
            params![name, color, id, uid],
        )
    }

    pub fn delete_tag(&self, id: &str, uid: &str) -> rusqlite::Result<usize> {
        self.conn().execute(
            "DELETE FROM tags WHERE id=?1 AND owner_id=?2",
            params![id, uid],
        )
    }
}
