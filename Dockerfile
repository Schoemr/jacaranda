# syntax=docker/dockerfile:1

# Which TeX Live flavour the final image is built on: slim (default) or full.
ARG TEX_VARIANT=slim

# ---------- TeX Live base (same as the spike) ----------
FROM debian:bookworm-slim AS base

ARG TL_YEAR=2025
ENV TL_REPO=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/${TL_YEAR}/tlnet-final

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates wget perl xz-utils fontconfig git make ghostscript \
    && rm -rf /var/lib/apt/lists/*

COPY install-tl.sh /usr/local/bin/install-tl.sh
RUN sed -i 's/\r$//' /usr/local/bin/install-tl.sh \
    && chmod +x /usr/local/bin/install-tl.sh \
    && useradd -m -u 1000 tex

# ---------- slim: curated collections ----------
FROM base AS slim
COPY profiles/slim.profile /tmp/tl.profile
RUN sed -i 's/\r$//' /tmp/tl.profile && install-tl.sh /tmp/tl.profile
ENV PATH=/opt/texlive/current-bin:$PATH
USER tex
WORKDIR /work

# ---------- full: everything ----------
FROM base AS full
COPY profiles/full.profile /tmp/tl.profile
RUN sed -i 's/\r$//' /tmp/tl.profile && install-tl.sh /tmp/tl.profile
ENV PATH=/opt/texlive/current-bin:$PATH
USER tex
WORKDIR /work

# ---------- frontend build ----------
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---------- server build ----------
FROM rust:1-bookworm AS server
WORKDIR /app
COPY app/Cargo.toml app/Cargo.lock ./
COPY app/src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked \
    && mkdir -p /out \
    && cp target/release/latex-editor /out/

# ---------- final image: TeX Live + server + frontend ----------
FROM ${TEX_VARIANT} AS app
USER root

ARG VERSION=dev

ENV DATA_DIR=/data \
    BIND=0.0.0.0:3000 \
    LATEX_RUNNER=local \
    STATIC_DIR=/app/web \
    TEXMFHOME=/data/texmf \
    openin_any=p \
    HOME=/home/tex

LABEL org.opencontainers.image.title="Jacaranda" \
      org.opencontainers.image.description="Self-hosted multi-project LaTeX editor" \
      org.opencontainers.image.source="https://github.com/Schoemr/jacaranda" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}"

COPY --from=server /out/latex-editor /usr/local/bin/latex-editor
COPY --from=web /web/dist /app/web
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod +x /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data \
    && chown tex:tex /data

WORKDIR /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:3000/ || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["latex-editor"]
VOLUME /data
