# Self-Hosted Railway RISC Zero zkVM STARK Worker (Zero Boundless / Zero Bonsai / Zero GPU)
FROM rust:1.82-bookworm AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl pkg-config libssl-dev clang cmake build-essential ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install RISC Zero toolchain (rzup) for compiling the zkVM guest ELF
RUN curl -L https://risczero.com/install | bash \
    && /root/.risc0/bin/rzup install

ENV PATH="/root/.risc0/bin:/root/.cargo/bin:${PATH}"

WORKDIR /app
COPY . .

RUN cargo build --release --bin ftdp-risc0-prover

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/target/release/ftdp-risc0-prover /usr/local/bin/ftdp-risc0-prover

ENV FTDP_NODE_URL="https://ftdp-node-production.up.railway.app"
ENV FTDP_PROVE_INTERVAL_SEC="900"

CMD ["ftdp-risc0-prover", "--daemon"]
