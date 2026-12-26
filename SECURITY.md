# Security

Jacaranda is meant for a home network or a small group of people you trust.

- LaTeX compiles are **not sandboxed**. Anyone with an account can run LaTeX on the server.
  `openin_any=p` stops simple reads outside a project, but it is not isolation.
- The first visitor to a fresh instance can create the first account. Create yours before
  you expose the app.
- Serve it over HTTPS (a reverse proxy) and set `COOKIE_SECURE=true` and `TRUST_PROXY=true`.
- Do not expose it directly to the internet.

## Reporting a vulnerability

Please open a private security advisory on GitHub
(Security > Report a vulnerability) instead of a public issue.
