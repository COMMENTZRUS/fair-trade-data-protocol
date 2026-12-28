# Self-bootstrapping Source Network defradb.rs v0.20.0 container (Apache-2.0 / MIT)
# Strictly uses sourcenetwork/defradb.rs (NEVER the BSL 1.1 Go binary).
# Pin base image digest in production builds, e.g.:
#   FROM ubuntu:24.04@sha256:<verified-digest-from-docker-hub>
# REQUIRE_CHECKSUM defaults to true (fail closed). Pass verified SHA-256 digests from the release page:
#   docker build --build-arg DEFRADB_SHA256_AMD64=<sha256> --build-arg DEFRADB_SHA256_ARM64=<sha256> ...
# Compute locally with:
#   curl -fsSL https://github.com/sourcenetwork/defradb.rs/releases/download/v0.20.0/defra_v0.20.0_linux_amd64.tar.gz | sha256sum
# For unverified local dev builds ONLY, explicitly pass: --build-arg REQUIRE_CHECKSUM=false
FROM ubuntu:24.04

ARG DEFRADB_VERSION=v0.20.0
ARG TARGETARCH=amd64
ARG DEFRADB_SHA256_AMD64=""
ARG DEFRADB_SHA256_ARM64=""
ARG REQUIRE_CHECKSUM=true

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl jq libssl3t64 libdbus-1-3 \
    && rm -rf /var/lib/apt/lists/*

RUN ARCH="${TARGETARCH}" && \
    EXPECTED_SHA="${DEFRADB_SHA256_AMD64}" && \
    if [ "${ARCH}" = "arm64" ]; then EXPECTED_SHA="${DEFRADB_SHA256_ARM64}"; else ARCH="amd64"; fi && \
    if [ "${REQUIRE_CHECKSUM}" = "true" ] && [ -z "${EXPECTED_SHA}" ]; then \
      echo "ERROR: REQUIRE_CHECKSUM=true requires DEFRADB_SHA256_${ARCH^^} to be set (or explicitly pass --build-arg REQUIRE_CHECKSUM=false for unverified local dev builds)" >&2; \
      exit 1; \
    fi && \
    curl -fsSL "https://github.com/sourcenetwork/defradb.rs/releases/download/${DEFRADB_VERSION}/defra_${DEFRADB_VERSION}_linux_${ARCH}.tar.gz" -o /tmp/defradb.tar.gz && \
    if [ -n "${EXPECTED_SHA}" ]; then \
      echo "${EXPECTED_SHA}  /tmp/defradb.tar.gz" | sha256sum -c -; \
    else \
      echo "WARNING: REQUIRE_CHECKSUM=false and DEFRADB_SHA256 not provided; skipping checksum verification (DEV ONLY)"; \
    fi && \
    tar -xzf /tmp/defradb.tar.gz -C /usr/local/bin && \
    rm -f /tmp/defradb.tar.gz && \
    if [ -f /usr/local/bin/defradb ]; then \
      chmod +x /usr/local/bin/defradb; \
    elif [ -f /usr/local/bin/defra ]; then \
      chmod +x /usr/local/bin/defra && ln -s /usr/local/bin/defra /usr/local/bin/defradb; \
    else \
      echo "ERROR: Neither defradb nor defra binary found in extracted release tarball" >&2; \
      exit 1; \
    fi && \
    defradb version

WORKDIR /opt/ftdp-defradb
COPY node/defradb/policies ./policies
COPY node/defradb/schemas ./schemas
COPY node/defradb/bootstrap-defradb.sh ./bootstrap-defradb.sh
COPY node/defradb/entrypoint.sh ./entrypoint.sh
RUN groupadd -r defradb && useradd -r -g defradb -d /data/defradb -s /sbin/nologin defradb && \
    sed -i 's/\r$//' ./bootstrap-defradb.sh ./entrypoint.sh && \
    chmod +x ./bootstrap-defradb.sh ./entrypoint.sh && \
    mkdir -p /data/defradb/keys && \
    chown -R defradb:defradb /data/defradb /opt/ftdp-defradb

USER defradb
ENV PORT=9181
EXPOSE 9181 9171

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s \
  CMD sh -c 'curl -sf "http://127.0.0.1:${PORT:-9181}/health-check" || exit 1'

ENTRYPOINT ["/opt/ftdp-defradb/entrypoint.sh"]
