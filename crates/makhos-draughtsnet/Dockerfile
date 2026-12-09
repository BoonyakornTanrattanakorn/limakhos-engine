# makhos-draughtsnet: draughtsnet worker for the Limakhos lidraughts fork.
#
# Build from the repository root (the workspace needs every member manifest):
#   docker build -f crates/makhos-draughtsnet/Dockerfile -t makhos-draughtsnet .
#
# Run:
#   docker run --rm -e DRAUGHTSNET_ENDPOINT=http://app:9663/draughtsnet -e DRAUGHTSNET_KEY=abcd1234 makhos-draughtsnet

FROM rust:1-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --release --locked -p makhos-draughtsnet

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --no-create-home --uid 10001 draughtsnet
COPY --from=builder /app/target/release/makhos-draughtsnet /usr/local/bin/makhos-draughtsnet
USER draughtsnet

# DRAUGHTSNET_KEY is required; set it at run time.
ENV DRAUGHTSNET_ENDPOINT=http://app:9663/draughtsnet \
    DRAUGHTSNET_CONCURRENCY=1

# SIGTERM (docker stop) is handled: in-flight jobs are handed back with /abort.
STOPSIGNAL SIGTERM
ENTRYPOINT ["makhos-draughtsnet"]
