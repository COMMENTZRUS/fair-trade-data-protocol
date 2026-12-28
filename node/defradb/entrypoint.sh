#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-9181}"
API_BIND="${DEFRADB_API_ADDR:-127.0.0.1:${PORT}}"
DATA_DIR="${DEFRADB_DATA_DIR:-/data/defradb}"
REQUIRE_ACP="${DEFRADB_REQUIRE_ACP:-true}"

# Bind libp2p P2P to loopback unless FTDP_DEFRADB_PEERS or DEFRADB_P2P_ADDR is explicitly configured
if [[ -n "${DEFRADB_P2P_ADDR:-}" ]]; then
  P2P_ADDR="${DEFRADB_P2P_ADDR}"
elif [[ -n "${FTDP_DEFRADB_PEERS:-}" ]]; then
  P2P_ADDR="/ip4/0.0.0.0/tcp/9171"
else
  P2P_ADDR="/ip4/127.0.0.1/tcp/9171"
fi

# Verify persistent volume permissions early (mounted root:root volumes on Railway/K8s fail under USER defradb)
if ! mkdir -p "${DATA_DIR}/keys" 2>/dev/null || [[ ! -w "${DATA_DIR}" ]]; then
  echo "[ftdp-defradb] ERROR: ${DATA_DIR} is not writable by uid=$(id -u). On Railway/Docker volumes owned by root, set volume permissions for user 'defradb' or configure runAsUser/fsGroup." >&2
  exit 1
fi

KEYRING_ARGS=(--keyring-backend file)
if [[ "${DEFRADB_ALLOW_INSECURE_NO_KEYRING:-false}" == "true" ]]; then
  if [[ "${NODE_ENV:-}" == "production" || -n "${RAILWAY_ENVIRONMENT:-}" ]]; then
    echo "[ftdp-defradb] ERROR: DEFRADB_ALLOW_INSECURE_NO_KEYRING=true is forbidden in production." >&2
    exit 1
  fi
  echo "[ftdp-defradb] WARNING: DEFRADB_ALLOW_INSECURE_NO_KEYRING=true (do not use in production!)"
  KEYRING_ARGS=(--no-keyring)
elif [[ -z "${DEFRA_KEYRING_SECRET:-}" ]]; then
  echo "[ftdp-defradb] ERROR: DEFRA_KEYRING_SECRET must be set (unless DEFRADB_ALLOW_INSECURE_NO_KEYRING=true in local dev)" >&2
  exit 1
fi

# Default DEFRADB_REQUIRE_ACP=true everywhere; disallow disabling outside explicit local dev opt-out
if [[ "${REQUIRE_ACP}" != "true" ]]; then
  if [[ "${NODE_ENV:-}" == "production" || -n "${RAILWAY_ENVIRONMENT:-}" || "${DEFRADB_ALLOW_INSECURE_NO_ACP:-false}" != "true" ]]; then
    echo "[ftdp-defradb] ERROR: DEFRADB_REQUIRE_ACP=true is mandatory by default (FtdpPiiVault & FtdpContextVault must stay encrypted and ACP-protected). Only local dev may set both DEFRADB_REQUIRE_ACP=false and DEFRADB_ALLOW_INSECURE_NO_ACP=true." >&2
    exit 1
  fi
  echo "[ftdp-defradb] WARNING: Running without ACP/encryption (explicit local dev opt-out)."
fi

if [[ "${API_BIND}" != 127.0.0.1:* && "${API_BIND}" != "[::1]:"* ]]; then
  echo "[ftdp-defradb] WARNING: DEFRADB_API_ADDR=${API_BIND} binds non-loopback; keep strictly inside a private Docker/VPC network (never expose port ${PORT} publicly)."
fi

echo "[ftdp-defradb] Starting Apache-2.0/MIT sourcenetwork/defradb.rs on ${API_BIND} (p2p=${P2P_ADDR})..."
defradb start \
  --rootdir "${DATA_DIR}" \
  --url "${API_BIND}" \
  --p2paddr "${P2P_ADDR}" \
  "${KEYRING_ARGS[@]}" \
  &
DEFRA_PID=$!

trap 'kill -TERM "${DEFRA_PID}" 2>/dev/null || true; wait "${DEFRA_PID}" 2>/dev/null || true' SIGTERM SIGINT

# Wait for HTTP API readiness
READY=0
for i in $(seq 1 60); do
  if curl -sfS "http://127.0.0.1:${PORT}/health-check" >/dev/null 2>&1; then
    echo "[ftdp-defradb] Ready on port ${PORT}."
    READY=1
    break
  fi
  sleep 1
done
if [[ "${READY}" -ne 1 ]]; then
  echo "[ftdp-defradb] ERROR: DefraDB did not become ready on port ${PORT}" >&2
  exit 1
fi

# Apply Zanzibar ACP policies & encrypted schema idempotently (fail closed when REQUIRE_ACP=true)
if [[ "${REQUIRE_ACP}" == "true" ]]; then
  echo "[ftdp-defradb] Bootstrapping idempotent ACP policies & encrypted FTDP schema..."
  DEFRADB_URL="http://127.0.0.1:${PORT}" DEFRADB_DATA_DIR="${DATA_DIR}" /opt/ftdp-defradb/bootstrap-defradb.sh
else
  echo "[ftdp-defradb] Bootstrapping FTDP v1, Comment Protocol v1 & ContextVault schemas (local dev only)..."
  SCHEMA_PAYLOAD='type FtdpAnonRecord {
  recordId: String @index(unique: true)
  deploymentId: String @index
  uidHash: String @index
  dataId: String @index
  schemaVersion: String
  timestamp: Int @index
  source: String
  flags: String
  anonJson: String
}

type FtdpPiiVault {
  recordId: String @index(unique: true)
  deploymentId: String @index
  uidHash: String @index
  piiCiphertext: String
  kmsKeyVersion: String
  timestamp: Int
}

type FtdpConsentState {
  deploymentId: String @index
  uidHash: String @index
  flags: String
  updatedAt: Int
}

type CommentRecord {
  recordId: String @index(unique: true)
  deploymentId: String @index
  uidHash: String @index
  targetUri: String @index
  parentId: String @index
  body: String
  flags: String
  timestamp: Int @index
}

type RatingRecord {
  recordId: String @index(unique: true)
  deploymentId: String @index
  uidHash: String @index
  targetUri: String @index
  score: Float
  maxScore: Float
  review: String
  flags: String
  timestamp: Int @index
}

type VoteRecord {
  recordId: String @index(unique: true)
  deploymentId: String @index
  uidHash: String @index
  targetUri: String @index
  direction: Int
  flags: String
  timestamp: Int @index
}

type FtdpContextVault {
  grantId: String @index(unique: true)
  ownerKey: String @index
  appDid: String @index
  scope: String
  ciphertext: String
  expiresAt: Int
  revokedAt: Int
  updatedAt: Int
}'

  curl -sfS -X POST "http://127.0.0.1:${PORT}/api/v0/collections" \
    -H "Content-Type: text/plain" \
    --data-binary "${SCHEMA_PAYLOAD}" \
    && echo "" \
    || echo "[ftdp-defradb] Schema already exists or returned non-zero (continuing)"
fi

# Helper for safely JSON-escaping strings if jq is unavailable
json_escape_fallback() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "${s}"
}

# Optional Federated P2P Replication (STRICTLY zero-PII collections ONLY — NEVER replicates FtdpPiiVault or FtdpContextVault!)
MULTIADDR_RE='^/(ip4|ip6|dns4|dns6|dns)/[A-Za-z0-9._:-]+/(tcp|udp)/[0-9]{1,5}/p2p/[1-9A-HJ-NP-Za-km-z]{32,64}$'
if [[ -n "${FTDP_DEFRADB_PEERS:-}" ]]; then
  echo "[ftdp-defradb] Configuring federated P2P peers (FtdpPiiVault & FtdpContextVault strictly excluded)..."
  IFS=',' read -ra PEER_LIST <<< "${FTDP_DEFRADB_PEERS}"
  for peer in "${PEER_LIST[@]}"; do
    # Pure bash trim (no xargs / subshell command injection)
    peer_trimmed="${peer#"${peer%%[![:space:]]*}"}"
    peer_trimmed="${peer_trimmed%"${peer_trimmed##*[![:space:]]}"}"
    if [[ -z "${peer_trimmed}" ]]; then
      continue
    fi
    if [[ ! "${peer_trimmed}" =~ ${MULTIADDR_RE} ]]; then
      echo "[ftdp-defradb] ERROR: Rejecting invalid multiaddr in FTDP_DEFRADB_PEERS" >&2
      exit 1
    fi
    if command -v jq >/dev/null 2>&1; then
      PAYLOAD_JSON="$(jq -nc --arg addr "${peer_trimmed}" '{addresses: [$addr]}')"
    else
      ESCAPED_PEER="$(json_escape_fallback "${peer_trimmed}")"
      PAYLOAD_JSON="{\"addresses\":[\"${ESCAPED_PEER}\"]}"
    fi
    curl -sfS -X POST "http://127.0.0.1:${PORT}/api/v0/p2p/peers" \
      -H "Content-Type: application/json" \
      -d "${PAYLOAD_JSON}" \
      && echo "" \
      || echo "[ftdp-defradb] Peer connect warning (continuing)"
  done

  for coll in FtdpAnonRecord FtdpConsentState CommentRecord RatingRecord VoteRecord; do
    curl -sfS -X POST "http://127.0.0.1:${PORT}/api/v0/p2p/collections" \
      -H "Content-Type: application/json" \
      -d "{\"collections\":[\"${coll}\"]}" \
      && echo "" \
      || echo "[ftdp-defradb] P2P collection sync warning for ${coll} (continuing)"
  done
  echo "[ftdp-defradb] Federated zero-PII P2P sync enabled (FtdpPiiVault & FtdpContextVault remain local-only)."
fi

wait "${DEFRA_PID}"
