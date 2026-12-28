# `eval.mts` on Linux with production's binaries. Built and run by `linux.mts`.
#
#   Node      the root Dockerfile's: node:24-alpine, so musl
#   Rust      rust/Dockerfile's: rust:1-slim-bookworm, glibc, release
#   Caddy     compose.yaml's: caddy:2
#   Postgres  17, as the managed cluster; Debian's glibc build
#
# One image, because the harness starts every process itself. From Google's
# mirror, as production's Dockerfiles do; the tags float, as theirs do.

FROM mirror.gcr.io/library/node:24-alpine AS node
LABEL "pqp-eval-linux"="1"
RUN corepack enable
WORKDIR /work
COPY . .
RUN pnpm install --frozen-lockfile --filter "@pqp/server..." \
 && pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build

# Only its toolchain is taken. The build happens in the last stage, on the same
# Debian, so that the compiler and the crates are kept once: the planted bugs
# need both later.
FROM mirror.gcr.io/library/rust:1-slim-bookworm AS rust

FROM mirror.gcr.io/library/caddy:2 AS caddy

FROM mirror.gcr.io/library/postgres:17-bookworm
LABEL "pqp-eval-linux"="1"
# A compiler and linker for the planted bugs, and `openssl` for a certificate.
RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Alpine's Node, on Alpine's libc.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /lib/ld-musl-*.so.1 /lib/
COPY --from=node /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/musl/
RUN echo /usr/lib/musl > "/etc/ld-musl-$(uname -m).path" && node --version

COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=rust /usr/local/rustup /usr/local/rustup
COPY --from=rust /usr/local/cargo /usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH PG_BIN=/usr/lib/postgresql/17/bin

# `fetch` as well: the planted bugs are compiled later, with no network. Only
# the binary is kept of the release build.
ARG JOBS=2
COPY rust /work/rust
RUN cd /work/rust && cargo fetch --locked \
 && cargo build --release --locked -j "$JOBS" -p pqp-server \
 && cp target/release/pqp-server /tmp/pqp-server && rm -rf target \
 && install -D /tmp/pqp-server target/release/pqp-server && rm /tmp/pqp-server \
 && chown -R postgres /work/rust "$CARGO_HOME"
# No debug symbols for the planted bugs: a third of the disk, same behaviour.
ENV CARGO_NET_OFFLINE=true CARGO_PROFILE_DEV_DEBUG=0

COPY --from=node --chown=postgres /work /work
WORKDIR /work
# `initdb` will not run as root.
USER postgres
ENTRYPOINT ["node", "tools/rust-contract/eval.mts"]
