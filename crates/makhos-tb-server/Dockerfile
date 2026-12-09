# makhos-tb-server: tablebase HTTP service (GET /api/tablebase?fen=).
#
# Build from the repository root (the workspace needs every member manifest):
#   docker build -f crates/makhos-tb-server/Dockerfile -t makhos-tb-server .
#
# Run (optionally mount pre-generated slices from `makhos-tbgen` at /data/tablebases):
#   docker run --rm -p 8081:8081 -v ./data/tablebases:/data/tablebases:ro makhos-tb-server

FROM rust:1-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --release --locked -p makhos-tb-server

FROM debian:bookworm-slim AS runtime
RUN useradd --system --no-create-home --uid 10001 tb \
 && mkdir -p /data/tablebases
COPY --from=builder /app/target/release/makhos-tb-server /usr/local/bin/makhos-tb-server
USER tb

ENV LIMAKHOS_TB_BIND=0.0.0.0:8081 \
    LIMAKHOS_TB_DIR=/data/tablebases \
    LIMAKHOS_TB_LAZY=1 \
    LIMAKHOS_TB_CORS_ORIGINS=https://limakhos.tanrattanakorn.com \
    RUST_LOG=makhos_tb_server=info,tower_http=info

VOLUME ["/data/tablebases"]
EXPOSE 8081
ENTRYPOINT ["makhos-tb-server"]
