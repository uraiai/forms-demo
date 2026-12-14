# Multi-stage build: compile in the official Rust image, then copy the binary
# into a slim runtime image. Build with the ob-service directory as context:
#
#   docker build -t ob-service ob-service
#
# Both stages are Debian bookworm, so the binary's glibc matches the runtime's.
FROM rust:1-bookworm AS builder
WORKDIR /src

# There is no database at build time: sqlx's query macros read the committed
# offline data in .sqlx/ instead. Re-run `cargo sqlx prepare` when a query
# changes, or this build fails.
ENV SQLX_OFFLINE=true

COPY . .
RUN cargo build --release --locked

FROM debian:bookworm-slim

# No libssl: every TLS client in the service is rustls. ca-certificates is for
# the ones that read the system trust store; curl is for a container health check.
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*

# UID 10000 to stay clear of any user the base image ships.
RUN useradd -u 10000 -m obuser

# Migrations are embedded (sqlx::migrate!), so the binary is the whole app.
COPY --from=builder /src/target/release/ob-service /usr/local/bin/ob-service

# 0.0.0.0, not the 127.0.0.1 dev default: connections arrive from the published
# port and from the frontend pod, neither of which is this container's loopback.
ENV BIND_ADDR=0.0.0.0:8888
EXPOSE 8888

USER obuser

CMD ["/usr/local/bin/ob-service"]
