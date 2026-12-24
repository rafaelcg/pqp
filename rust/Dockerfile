# The Rust API's image. Nothing builds it for production yet: rust.yml builds
# and starts it so that it is known to work on the day something does.
#
#   docker build --tag pqp-server-rs rust
#
# Bases come from Google's Docker Hub mirror for the reason the root Dockerfile
# gives: anonymous pulls from Docker Hub hit a rate limit on shared runners.
FROM mirror.gcr.io/library/rust:1-slim-bookworm AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p pqp-server

# glibc and nothing else: no shell, no package manager, not root.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /src/target/release/pqp-server /pqp-server
ENV NODE_ENV=production PORT=3001
EXPOSE 3001
# Same numbers as the Node container in tools/api-host/compose.yaml.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD ["/pqp-server", "healthcheck"]
# SIGTERM reaches the process directly: it is PID 1 and it drains.
ENTRYPOINT ["/pqp-server"]
