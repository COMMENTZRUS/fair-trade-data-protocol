#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-9181}"
API_BIND="${DEFRADB_API_ADDR:-127.0.0.1:${PORT}}"
P2P_ADDR="${DEFRADB_P2P_ADDR:-/ip4/0.0.0.0/tcp/9171}"
DATA_DIR="${DEFRADB_DATA_DIR:-/data/defradb}"
mkdir -p "${DATA_DIR}/keys"

KEYRING_ARGS=(--keyring-backend file)
if [[ "${DEFRADB_ALLOW_INSECURE_NO_KEYRING:-false}" == "true" ]]; then
  echo "[ftdp-defradb] WARNING: DEFRADB_ALLOW_INSECURE_NO_KEYRING=true (do not use in production!)"
  KEYRING_ARGS=(--no-keyring)
elif [[ -z "${DEFRA_KEYRING_SECRET:-}" ]]; then
  echo "[ftdp-defradb] ERROR: DEFRA_KEYRING_SECRET must be set (unless DEFRADB_ALLOW_INSECURE_NO_KEYRING=true)" >&2
  exit 1
fi

echo "[ftdp-defradb] Starting Apache-2.0/MIT sourcenetwork/defradb.rs on ${API_BIND}..."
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
  if curl -sf "http://127.0.0.1:${PORT}/health-check" >/dev/null 2>&1; then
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

# Fail closed in production if Zanzibar ACP + @encrypted FtdpPiiVault mode is disabled
if [[ "${DEFRADB_REQUIRE_ACP:-false}" != "true" ]] && [[ "${NODE_ENV:-}" == "production" || -n "${RAILWAY_ENVIRONMENT:-}" ]]; then
  echo "[ftdp-defradb] ERROR: DEFRADB_REQUIRE_ACP=true is mandatory in production (FtdpPiiVault must stay encrypted and ACP-protected)." >&2
  exit 1
fi

# Apply Zanzibar ACP policies & encrypted schema when available (fail closed when DEFRADB_REQUIRE_ACP=true)
if [[ "${DEFRADB_REQUIRE_ACP:-false}" == "true" ]]; then
  echo "[ftdp-defradb] Applying required ACP policies & encrypted FTDP schema..."
  DEFRADB_URL="http://127.0.0.1:${PORT}" ./bootstrap-defradb.sh
else
  echo "[ftdp-defradb] Bootstrapping FTDP v1 & Comment Protocol v1 schemas (local/staging)..."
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
}'

  curl -sfS -X POST "http://127.0.0.1:${PORT}/api/v0/collections" \
    -H "Content-Type: text/plain" \
    --data-binary "${SCHEMA_PAYLOAD}" \
    && echo "" \
    || echo "[ftdp-defradb] Schema already exists or returned non-zero (continuing)"
fi

# Optional Federated P2P Replication (STRICTLY zero-PII collections ONLY — NEVER replicates FtdpPiiVault!)
MULTIADDR_RE='^/(ip4|ip6|dns4|dns6|dns)/[A-Za-z0-9._:-]+/(tcp|udp)/[0-9]{1,5}/p2p/[1-9A-HJ-NP-Za-km-z]{32,64}$'
if [[ -n "${FTDP_DEFRADB_PEERS:-}" ]]; then
  echo "[ftdp-defradb] Configuring federated P2P peers (FtdpPiiVault strictly excluded)..."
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
      PAYLOAD_JSON="{\"addresses\":[\"${peer_trimmed}\"]}"
    fi
    curl -sS -X POST "http://127.0.0.1:${PORT}/api/v0/p2p/peers" \
      -H "Content-Type: application/json" \
      -d "${PAYLOAD_JSON}" \
      && echo "" \
      || echo "[ftdp-defradb] Peer connect warning (continuing)"
  done

  for coll in FtdpAnonRecord FtdpConsentState CommentRecord RatingRecord VoteRecord; do
    curl -sS -X POST "http://127.0.0.1:${PORT}/api/v0/p2p/collections" \
      -H "Content-Type: application/json" \
      -d "{\"collections\":[\"${coll}\"]}" \
      && echo "" \
      || echo "[ftdp-defradb] P2P collection sync warning for ${coll} (continuing)"
  done
  echo "[ftdp-defradb] Federated zero-PII P2P sync enabled (FtdpPiiVault remains local-only)."
fi

wait "${DEFRA_PID}"
