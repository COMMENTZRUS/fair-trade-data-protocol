#!/usr/bin/env bash
set -euo pipefail

DEFRADB_URL="${DEFRADB_URL:-http://127.0.0.1:9181}"
DATA_DIR="${DEFRADB_DATA_DIR:-/data/defradb}"
IDENTITY="${FTDP_OPERATOR_IDENTITY:-ftdp-operator}"
POLICY_STATE_FILE="${DATA_DIR}/.ftdp-policy-ids"
SCHEMA_STATE_FILE="${DATA_DIR}/.ftdp-schema-sha256"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

HEX64_RE='^[0-9a-f]{64}$'

extract_policy_id() {
  local raw="$1"
  local id=""
  if command -v jq >/dev/null 2>&1; then
    id="$(printf '%s' "${raw}" | jq -er 'if type == "object" then (.ID // .id // .policyID // .PolicyID // empty) else empty end' 2>/dev/null | tr '[:upper:]' '[:lower:]' || true)"
  fi
  if [[ -z "${id}" ]]; then
    id="$(printf '%s' "${raw}" | grep -Eo '(^|[^0-9a-fA-F])[0-9a-fA-F]{64}([^0-9a-fA-F]|$)' | head -n1 | grep -Eo '[0-9a-fA-F]{64}' | tr '[:upper:]' '[:lower:]' || true)"
  fi
  if [[ "${id}" =~ ${HEX64_RE} ]]; then
    printf '%s' "${id}"
    return 0
  fi
  return 1
}

read_persisted_policy_id() {
  local key="$1"
  if [[ ! -f "${POLICY_STATE_FILE}" ]]; then
    return 0
  fi
  local val
  val="$(grep -E "^${key}=" "${POLICY_STATE_FILE}" | tail -n1 | cut -d'=' -f2- | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]' || true)"
  if [[ "${val}" =~ ${HEX64_RE} ]]; then
    printf '%s' "${val}"
  fi
}

echo "Checking defradb.rs health at ${DEFRADB_URL}..."
curl -sfS "${DEFRADB_URL}/health-check"
echo ""

# Idempotently provision/verify operator identity in persistent keyring
KEYRING_ARGS=()
if [[ "${DEFRADB_ALLOW_INSECURE_NO_KEYRING:-false}" == "true" ]]; then
  KEYRING_ARGS=(--no-keyring)
elif [[ -z "${DEFRA_KEYRING_SECRET:-}" ]]; then
  echo "ERROR: DEFRA_KEYRING_SECRET must be set to access identity '${IDENTITY}'" >&2
  exit 1
fi

if [[ "${DEFRADB_ALLOW_INSECURE_NO_KEYRING:-false}" != "true" ]]; then
  mkdir -p "${DATA_DIR}"
  if ! defradb keyring list --rootdir "${DATA_DIR}" 2>/dev/null | grep -Fq "${IDENTITY}"; then
    echo "Creating persistent DefraDB operator identity '${IDENTITY}' in ${DATA_DIR}..."
    if ! defradb keyring generate "${IDENTITY}" --rootdir "${DATA_DIR}" >/dev/null 2>&1; then
      defradb keyring new "${IDENTITY}" --rootdir "${DATA_DIR}" >/dev/null 2>&1 || {
        echo "ERROR: Failed to provision DefraDB identity '${IDENTITY}' in ${DATA_DIR}. Pre-provision it via 'defradb keyring new' or check DEFRA_KEYRING_SECRET/volume permissions." >&2
        exit 1
      }
    fi
  else
    echo "Operator identity '${IDENTITY}' already present in ${DATA_DIR}."
  fi
fi

ANON_POLICY_ID="$(read_persisted_policy_id DEFRADB_ANON_POLICY_ID)"
PII_POLICY_ID="$(read_persisted_policy_id DEFRADB_PII_POLICY_ID)"
CONTEXT_VAULT_POLICY_ID="$(read_persisted_policy_id DEFRADB_CONTEXT_VAULT_POLICY_ID)"

if [[ -z "${ANON_POLICY_ID}" ]]; then
  echo "Registering FTDP Anon Record Zanzibar ACP policy..."
  ANON_OUT="$(defradb client acp document policy add \
    --url "${DEFRADB_URL}" \
    -f "${SCRIPT_DIR}/policies/ftdp-anon-policy.yml" \
    --identity "${IDENTITY}" \
    "${KEYRING_ARGS[@]}")"
  ANON_POLICY_ID="$(extract_policy_id "${ANON_OUT}" || true)"
else
  echo "Skipping FTDP Anon Record policy add (persisted ID found)."
fi

if [[ -z "${PII_POLICY_ID}" ]]; then
  echo "Registering FTDP PII Vault Zanzibar ACP policy..."
  PII_OUT="$(defradb client acp document policy add \
    --url "${DEFRADB_URL}" \
    -f "${SCRIPT_DIR}/policies/ftdp-pii-policy.yml" \
    --identity "${IDENTITY}" \
    "${KEYRING_ARGS[@]}")"
  PII_POLICY_ID="$(extract_policy_id "${PII_OUT}" || true)"
else
  echo "Skipping FTDP PII Vault policy add (persisted ID found)."
fi

if [[ -z "${CONTEXT_VAULT_POLICY_ID}" ]]; then
  echo "Registering FTDP Context Vault Zanzibar ACP policy..."
  CTX_OUT="$(defradb client acp document policy add \
    --url "${DEFRADB_URL}" \
    -f "${SCRIPT_DIR}/policies/ftdp-context-vault-policy.yml" \
    --identity "${IDENTITY}" \
    "${KEYRING_ARGS[@]}")"
  CONTEXT_VAULT_POLICY_ID="$(extract_policy_id "${CTX_OUT}" || true)"
else
  echo "Skipping FTDP Context Vault policy add (persisted ID found)."
fi

if [[ ! "${ANON_POLICY_ID}" =~ ${HEX64_RE} || ! "${PII_POLICY_ID}" =~ ${HEX64_RE} || ! "${CONTEXT_VAULT_POLICY_ID}" =~ ${HEX64_RE} ]]; then
  echo "ERROR: Could not extract valid 64-hex policy IDs. Verify defradb output or set them in ${POLICY_STATE_FILE}." >&2
  exit 1
fi

umask 077
TMP_STATE="$(mktemp "${DATA_DIR}/.ftdp-policy-ids.XXXXXX")"
cat > "${TMP_STATE}" <<EOF
DEFRADB_ANON_POLICY_ID=${ANON_POLICY_ID}
DEFRADB_PII_POLICY_ID=${PII_POLICY_ID}
DEFRADB_CONTEXT_VAULT_POLICY_ID=${CONTEXT_VAULT_POLICY_ID}
EOF
mv "${TMP_STATE}" "${POLICY_STATE_FILE}"

TMP_SCHEMA="$(mktemp)"
trap 'rm -f "${TMP_SCHEMA}"' EXIT
sed -e "s/<ANON_POLICY_ID>/${ANON_POLICY_ID}/g" \
    -e "s/<PII_POLICY_ID>/${PII_POLICY_ID}/g" \
    -e "s/<CONTEXT_VAULT_POLICY_ID>/${CONTEXT_VAULT_POLICY_ID}/g" \
    "${SCRIPT_DIR}/schemas/ftdp-v1.graphql" > "${TMP_SCHEMA}"

SCHEMA_SHA="$(sha256sum "${TMP_SCHEMA}" | awk '{print $1}')"
PREV_SCHEMA_SHA=""
if [[ -f "${SCHEMA_STATE_FILE}" ]]; then
  PREV_SCHEMA_SHA="$(tr -d '[:space:]' < "${SCHEMA_STATE_FILE}" || true)"
fi

ALL_COLLECTIONS_EXIST=0
if DESCRIBE_OUT="$(defradb client collection describe --url "${DEFRADB_URL}" 2>/dev/null || true)"; then
  if [[ -n "${DESCRIBE_OUT}" ]]; then
    ALL_COLLECTIONS_EXIST=1
    for coll in FtdpAnonRecord FtdpPiiVault FtdpConsentState CommentRecord RatingRecord VoteRecord FtdpContextVault; do
      if ! printf '%s' "${DESCRIBE_OUT}" | grep -Fq "${coll}"; then
        ALL_COLLECTIONS_EXIST=0
        break
      fi
    done
  fi
fi

if [[ "${PREV_SCHEMA_SHA}" == "${SCHEMA_SHA}" && "${ALL_COLLECTIONS_EXIST}" -eq 1 ]]; then
  echo "Skipping FTDP v1 schema add (all collections and schema hash already persisted)."
elif [[ "${ALL_COLLECTIONS_EXIST}" -eq 1 && -n "${PREV_SCHEMA_SHA}" ]]; then
  echo "WARNING: Collections exist but schema hash changed; skipping destructive auto-add. Apply migration intentionally."
else
  echo "Applying FTDP v1 GraphQL schema..."
  defradb client schema add --url "${DEFRADB_URL}" --filepath "${TMP_SCHEMA}" --identity "${IDENTITY}" "${KEYRING_ARGS[@]}"
  printf '%s\n' "${SCHEMA_SHA}" > "${SCHEMA_STATE_FILE}"
fi

echo "Done! Export these in your ftdp-node environment:"
echo "  DEFRADB_ANON_POLICY_ID=${ANON_POLICY_ID}"
echo "  DEFRADB_PII_POLICY_ID=${PII_POLICY_ID}"
echo "  DEFRADB_CONTEXT_VAULT_POLICY_ID=${CONTEXT_VAULT_POLICY_ID}"
