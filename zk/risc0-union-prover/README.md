# FTDP Hybrid ZK Prover on Railway (`zk/risc0-union-prover`)

**100% self-hosted on Railway — zero Boundless, zero Bonsai, zero GPU required.**

FTDP runs a **Hybrid ZK Architecture** entirely inside Railway:
1. **Live Railway BLS12-381 Groth16 Epoch Prover (`node/src/agentic/groth16Prover.ts`)** — built directly into `ftdp-node` (~50 MB RAM, < 50 ms per union). Automatically proves every Data Union's canonical RISC Zero `ReceiptClaim` digest (`piiFields == 0` enforced via R1CS constraint `1 * piiScalar == 0`) into a compact **196-byte BLS12-381 Groth16 proof** (`groth16Verified: true`) for instant Browser Light Node verification.
2. **Self-Hosted Railway RISC Zero zkVM STARK Worker (`zk/risc0-union-prover`)** — executes the full Rust guest circuit (`verify_and_aggregate_epoch`, emitting camelCase `UnionEpochJournal` JSON) in pure CPU **Succinct STARK** mode (`ProverOpts::succinct()`, zero Docker-in-Docker) and publishes signed STARK receipts to `POST /v1/zk/receipts`, upgrading unions to `proofMode: "hybrid-risc0-stark+groth16"`.

## Security & Verification Invariants

- **Pinned Server Verifying Key (`400 untrusted_verifying_key`):** `POST /v1/zk/receipts` always verifies Groth16 proofs against the server's pinned verifying key (`getFtdpGroth16Keypair().vk`) and strictly rejects caller-supplied mismatched VKs.
- **Deterministic Production SRS (`FTDP_ZK_SRS_SEED`):** Set `FTDP_ZK_SRS_SEED` (64-hex random secret) on `ftdp-node` so the BLS12-381 Groth16 proving/verifying keypair stays pinned across Railway restarts.
- **Server-Recomputed Public Inputs & Field Range Checks:** `publicInputs` are derived strictly from the server-recomputed `ReceiptClaim.splitClaim`, and `risc0Verifier.ts` fails closed on any field element `< 0` or `>= Fr.ORDER`.
- **Authenticated STARK Attestation (`400 unverified_stark_flag`):** Bare `{ starkVerified: true }` flags are rejected. In succinct STARK mode (`sealHex` is empty), `ftdp-node` does **not** verify a raw STARK proof on-node — instead it verifies an HMAC-SHA256 `starkAttestation` over `ftdp:stark-attest:v1:<unionId>:<claimDigest>:<starkReceiptHash>` signed with the shared `FTDP_ZK_WORKER_SECRET` (matching `host/src/main.rs` and `node/src/agentic/passport.ts`). `POST /v1/zk/receipts` requires operator auth (`x-ftdp-api-key`, `FTDP_OPERATOR_SUBJECTS`, or `manage:union` agent key).
- **Journal Schema Parity:** The guest commits camelCase `UnionEpochJournal` JSON containing `revocationRoot`, `recordsRoot`, `shareWeightsRoot`, and `totalShareUnits`. `ftdp-node` derives the `ReceiptClaim` digest from `journalHex` and binds those fields alongside live `consentRevocationRoot`.
- **Fail-Closed Startup in Production:** The daemon runs as non-root user `risc0`, forbids plaintext `http://` `FTDP_NODE_URL` in production (strict exact-host parsing), and exits immediately if `FTDP_API_KEY`, `FTDP_ZK_WORKER_SECRET`, or `FTDP_ZK_RECORDS_JSON` (or `--records-file`) is unset. Public GET endpoints `/v1/passport/witness-bundle` and `/v1/consent/revocations` are fetched without sending `x-ftdp-api-key` (least privilege).

## Deploy the Rust RISC Zero STARK Worker on Railway (Optional Companion Service)

1. Generate and commit a reproducible `Cargo.lock` + record the compiled `FTDP_UNION_GUEST_ID` (requires online Rust `1.97.1` + `rzup` toolchain; RISC Zero `v3.2.0` fixes the 3 soundness advisories affecting `<= 3.1.0` and uses Groth16 selector `0x2f34b762`):
   ```bash
   cd zk/risc0-union-prover
   curl -fsSL https://risczero.com/install -o /tmp/risc0-install.sh
   sha256sum /tmp/risc0-install.sh   # save as RZUP_INSTALLER_SHA256 build arg
   bash /tmp/risc0-install.sh && rm -f /tmp/risc0-install.sh
   rzup install rust
   rzup install cargo-risczero 3.2.0
   rzup install r0vm 3.2.0
   cargo build --release --bin ftdp-risc0-prover
   # Commit the generated Cargo.lock and capture imageId from the startup banner
   ```
2. In Railway, click **New Service → GitHub Repo → `fair-trade-data-protocol`**
3. Set **Root Directory** to `zk/risc0-union-prover` (Railway detects `Dockerfile` + `railway.json` automatically; pass `RZUP_INSTALLER_SHA256` build arg, or `REQUIRE_RZUP_CHECKSUM=false` strictly for unverified dev builds)
4. Set **required** environment variables on the worker service:
   - `FTDP_NODE_URL=https://ftdp-node-production.up.railway.app` (`https://` required in production)
   - `FTDP_API_KEY=<operator API key matching ftdp-node>`
   - `FTDP_ZK_WORKER_SECRET=<shared random secret matching ftdp-node — REQUIRED in production>`
   - `FTDP_ZK_RECORDS_JSON=<JSON object keyed by union_id containing ConsentedZeroPiiRecord[]>` (or pass `--records-file <path>`)
   - `FTDP_PROVE_INTERVAL_SEC=900` (optional; proves every 15 minutes)
5. On `ftdp-node`, set:
   - `FTDP_API_KEY=<same operator API key>`
   - `FTDP_ZK_WORKER_SECRET=<same shared worker secret>`
   - `FTDP_ZK_SRS_SEED=<64-hex persistent seed>` (or mount `FTDP_ZK_CEREMONY_KEY_PATH` + `FTDP_ZK_STRICT_CEREMONY=true`)
   - `FTDP_RISC0_IMAGE_ID=<0x... imageId printed on startup by the worker>`

## Local Single-Shot Proving

```bash
curl -fsSL https://risczero.com/install | bash && rzup install rust && rzup install cargo-risczero 3.2.0 && rzup install r0vm 3.2.0
cargo run --release --bin ftdp-risc0-prover -- epoch-witness.json receipt.json
```
