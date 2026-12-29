# Self-Hosted Railway RISC Zero zkVM STARK Worker (Zero Boundless / Zero Bonsai / Zero GPU)
# Pin base image digests in production builds via --build-arg:
#   --build-arg RUST_BASE_IMAGE=rust:1.97.1-bookworm@sha256:<verified-digest>
#   --build-arg DEBIAN_BASE_IMAGE=debian:bookworm-slim@sha256:<verified-digest>
# Cargo.lock and methods/guest/Cargo.lock are committed for reproducible FTDP_UNION_GUEST_ID builds.
# Pass the verified installer SHA-256 from https://risczero.com/install:
#   curl -fsSL https://risczero.com/install | sha256sum
#   docker build --build-arg RZUP_INSTALLER_SHA256=<sha256> ...
# For unverified local dev builds ONLY, explicitly pass: --build-arg REQUIRE_RZUP_CHECKSUM=false
ARG RUST_BASE_IMAGE=rust:1.97.1-bookworm
ARG DEBIAN_BASE_IMAGE=debian:bookworm-slim
FROM ${RUST_BASE_IMAGE} AS builder

ARG RISC0_VERSION=3.2.0
ARG RZUP_INSTALLER_SHA256=""
ARG REQUIRE_RZUP_CHECKSUM=true

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl pkg-config libssl-dev clang cmake build-essential ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install pinned RISC Zero v3.2.0 toolchain (rzup + cargo-risczero + r0vm + rust guest target)
RUN if [ "${REQUIRE_RZUP_CHECKSUM}" = "true" ] && [ -z "${RZUP_INSTALLER_SHA256}" ]; then \
      echo "ERROR: REQUIRE_RZUP_CHECKSUM=true requires RZUP_INSTALLER_SHA256 (or pass --build-arg REQUIRE_RZUP_CHECKSUM=false for unverified dev builds)" >&2; \
      exit 1; \
    fi && \
    curl -fsSL https://risczero.com/install -o /tmp/risc0-install.sh && \
    if [ -n "${RZUP_INSTALLER_SHA256}" ]; then \
      echo "${RZUP_INSTALLER_SHA256}  /tmp/risc0-install.sh" | sha256sum -c -; \
    else \
      echo "WARNING: REQUIRE_RZUP_CHECKSUM=false; skipping rzup installer checksum verification (DEV ONLY)"; \
    fi && \
    bash /tmp/risc0-install.sh && \
    rm -f /tmp/risc0-install.sh && \
    /root/.risc0/bin/rzup install rust && \
    /root/.risc0/bin/rzup install cargo-risczero "${RISC0_VERSION}" && \
    /root/.risc0/bin/rzup install r0vm "${RISC0_VERSION}"

ENV PATH="/root/.risc0/bin:/root/.cargo/bin:${PATH}"

WORKDIR /app
COPY . .

# Enforce reproducible builds with --locked once Cargo.lock is committed
RUN if [ -f Cargo.lock ]; then \
      cargo build --release --locked --bin ftdp-risc0-prover; \
    else \
      echo "WARNING: Cargo.lock missing; commit Cargo.lock for reproducible FTDP_UNION_GUEST_ID builds" >&2 && \
      cargo build --release --bin ftdp-risc0-prover; \
    fi

FROM ${DEBIAN_BASE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -r risc0 && useradd -r -g risc0 -d /nonexistent -s /sbin/nologin risc0

COPY --from=builder --chown=root:root /app/target/release/ftdp-risc0-prover /usr/local/bin/ftdp-risc0-prover
RUN chmod 0755 /usr/local/bin/ftdp-risc0-prover

USER risc0

# Required runtime env vars in production (never bake secrets into the image):
#   FTDP_API_KEY, FTDP_ZK_WORKER_SECRET, FTDP_ZK_RECORDS_JSON (or mount --records-file)
ENV FTDP_NODE_URL="https://ftdp-node-production.up.railway.app"
ENV FTDP_PROVE_INTERVAL_SEC="900"

CMD ["ftdp-risc0-prover", "--daemon"]
