# Jacaranda

A self-hosted LaTeX editor for a home server or a small group. Write in the browser, compile
with `latexmk`, and see the PDF next to your source.

## Screenshots

| | Light | Dark |
|---|---|---|
| **Projects** | ![Projects page, light theme](docs/Jacaranda%20light%20projects.png) | ![Projects page, dark theme](docs/Jacaranda%20dark%20projects.png) |
| **Editor** | ![Editor, light theme](docs/Jacaranda%20light%20editor.png) | ![Editor, dark theme](docs/Jacaranda%20dark%20editor.png) |

## Features

- Accounts, projects and colour-coded tags
- File tree with inline rename, drag and drop, uploads and an image viewer
- CodeMirror 6 editor with LaTeX highlighting and context-aware autocomplete
- Live PDF preview, zoom, download, and a separate live preview tab
- Clickable error list that jumps to the line
- Git-backed version history: save versions, view diffs, restore a file or the whole project
- Cross-project search
- Starter templates (article, assignment, report, slides, letter, résumé)
- Missing packages are offered for installation and installed on demand
- Themes (Jacaranda light and dark, high contrast light and dark) and a full custom colour editor
- Works on phones and tablets

> **Read the security notes below before exposing this to a network.**

## Quick start

Requires Docker.

```sh
docker run -d --name jacaranda \
  -p 3000:3000 \
  -v jacaranda-data:/data \
  --restart unless-stopped \
  schoemr/jacaranda:slim
```

Open `http://<this-machine>:3000` and **create your account straight away**: the first
visitor to a fresh instance becomes the owner.

With Docker Compose:

```sh
curl -O https://raw.githubusercontent.com/Schoemr/jacaranda/main/compose.yaml
curl -o .env https://raw.githubusercontent.com/Schoemr/jacaranda/main/.env.example
docker compose up -d
```

## Images

| Tag | Contents | Size |
|-----|----------|------|
| `slim` (also `latest`) | Curated TeX Live: LaTeX recommended, recommended fonts, maths, TikZ, BibTeX extras, `biber`, `latexmk` | about 1.6 GB |
| `full` | The complete TeX Live | several GB |

Versioned tags look like `1.0.0-slim`. `slim` has no XeTeX or LuaTeX. If a document needs a
package `slim` lacks, Jacaranda offers to install it (and anything else the project needs) after a
failed compile. Installed packages live in the data volume and survive upgrades. Use `full`
when you want everything available from the start.

## Configuration

Environment variables (set them in `.env` when using Compose):

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `3000` | Host port (Compose only; the container always listens on 3000) |
| `TAG` | `slim` | Image tag to run (Compose only) |
| `ALLOW_SIGNUP` | `false` | Allow new accounts after the first one |
| `COOKIE_SECURE` | `false` | Mark the session cookie `Secure`. Needs HTTPS |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For` and `X-Forwarded-Host` from a reverse proxy |
| `ALLOWED_ORIGINS` | empty | Extra allowed origins, comma separated |
| `CSP` | on | Set to `0` to turn off the Content-Security-Policy header (debugging only) |

## Security

- **Use HTTPS.** Over plain HTTP, passwords and sessions can be read on the network. Put the
  app behind a reverse proxy (Nginx Proxy Manager, Caddy, Traefik) with TLS, then set
  `COOKIE_SECURE=true` and `TRUST_PROXY=true`. Setting `COOKIE_SECURE` on plain HTTP makes
  login fail.
- **Compiles are not sandboxed.** Anyone with an account can run LaTeX on your server.
  `openin_any=p` blocks simple reads of other users' files but is not isolation. Only create
  accounts for people you trust.
- **Do not expose it directly to the internet.**
- Passwords are hashed with Argon2id. Sessions are random tokens in `HttpOnly`, `SameSite=Strict`
  cookies, and only their hashes are stored. Sign-in attempts are rate limited.
- There is no password reset yet. A forgotten password means editing the database by hand.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Your data

Everything lives in the `jacaranda-data` volume at `/data`: the SQLite database, every
project folder (each is a Git repository) and installed TeX packages.

Back up:

```sh
docker run --rm -v jacaranda-data:/data -v "$PWD":/backup debian:bookworm-slim \
  tar czf /backup/jacaranda-backup.tgz -C /data .
```

Restore into an empty volume:

```sh
docker run --rm -v jacaranda-data:/data -v "$PWD":/backup debian:bookworm-slim \
  sh -c "cd /data && tar xzf /backup/jacaranda-backup.tgz && chown -R 1000:1000 /data"
```

`docker compose down -v` deletes the volume. Plain `docker compose down` does not.

## Updating

```sh
docker compose pull
docker compose up -d
```

## Building from source

```sh
git clone https://github.com/Schoemr/jacaranda.git
cd jacaranda
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

The first build installs TeX Live and takes a while (about 25 minutes for `slim`). Later builds
reuse the cached layers. For the full distribution: `TEX_VARIANT=full`.

## Development

Requires Rust, Node 22 and Docker.

```sh
# the TeX Live image the dev server compiles in
docker build --target slim -t latex-editor:slim .

# backend (http://127.0.0.1:3000)
cd app && cargo run

# frontend with hot reload (http://localhost:5173), proxies /api to the backend
cd web && npm install && npm run dev
```

Run the tests:

```sh
cd app && cargo test                 # no Docker needed
cd app && cargo test -- --ignored    # compile tests; need the latex-editor:slim image
cd web && npx tsc
```

Layout: `app/` is the Rust server (Axum, SQLite, the `git` CLI), `web/` is the TypeScript
frontend (Vite), `profiles/` and `install-tl.sh` install TeX Live in the image.

## Credits

- Resume template: [Jake's Resume](https://github.com/jakegut/resume) by Jake Gutierrez (MIT),
  based on [sb2nov/resume](https://github.com/sb2nov/resume) by Sourabh Bajaj.
- Built with [CodeMirror](https://codemirror.net/), [PDF.js](https://mozilla.github.io/pdf.js/),
  [Axum](https://github.com/tokio-rs/axum), [TeX Live](https://tug.org/texlive/) and
  [Vite](https://vitejs.dev/). The Docker images contain TeX Live, whose packages carry their
  own licenses.
- More free templates: the [Overleaf Gallery](https://www.overleaf.com/latex/templates) and
  [LaTeX Templates](https://latextemplates.com/).

## License

[MIT](LICENSE). Third-party software keeps its own licenses.
