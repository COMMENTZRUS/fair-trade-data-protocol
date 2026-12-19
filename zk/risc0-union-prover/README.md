# FTDP Hybrid ZK Prover on Railway (`zk/risc0-union-prover`)

**100% self-hosted on Railway — zero Boundless, zero Bonsai, zero GPU required.**

FTDP runs a **Hybrid ZK Architecture** entirely inside Railway:
1. **Live Railway BLS12-381 Groth16 Epoch Prover (`node/src/agentic/groth16Prover.ts`)** — built directly into `ftdp-node` (~50 MB RAM, < 50 ms per union). Automatically proves every Data Union's canonical RISC Zero `ReceiptClaim` digest (`piiFields == 0` enforced via R1CS constraint `1 * piiScalar == 0`) into a compact **196-byte BLS12-381 Groth16 proof** (`groth16Verified: true`) for instant Browser Light Node verification.
2. **Self-Hosted Railway RISC Zero zkVM STARK Worker (`zk/risc0-union-prover`)** — executes the full Rust guest circuit (`verify_and_aggregate_epoch`, emitting camelCase `UnionEpochJournal` JSON) in pure CPU **Succinct STARK** mode (`ProverOpts::succinct()`, zero Docker-in-Docker) and publishes signed STARK receipts to `POST /v1/zk/receipts`, upgrading unions to `proofMode: "hybrid-risc0-stark+groth16"`.

## Security & Verification Invariants

- **Pinned Server Verifying Key (`400 untrusted_verifying_key`):** `POST /v1/zk/receipts` always verifies Groth16 proofs against the server's pinned verifying key (`getFtdpGroth16Keypair().vk`) and strictly rejects caller-supplied mismatched VKs.
- **Deterministic Production SRS (`FTDP_ZK_SRS_SEED`):** Set `FTDP_ZK_SRS_SEED` (64-hex random secret) on `ftdp-node` so the BLS12-381 Groth16 proving/verifying keypair stays pinned across Railway restarts.
- **Server-Recomputed Public Inputs & Field Range Checks:** `publicInputs` are derived strictly from the server-recomputed `ReceiptClaim.splitClaim`, and `risc0Verifier.ts` fails closed on any field element `< 0` or `>= Fr.ORDER`.
- **Authenticated STARK Attestation (`400 unverified_stark_flag`):** Bare `{ starkVerified: true }` flags are rejected. The STARK worker must attach an HMAC-SHA256 `starkAttestation` over `ftdp-stark-v1|unionId|imageId|claimDigest|journalDigest` using the shared operator secret, and `POST /v1/zk/receipts` requires operator auth (`x-ftdp-api-key`, `FTDP_OPERATOR_SUBJECTS`, or `manage:union` agent key).

## Deploy the Rust RISC Zero STARK Worker on Railway (Optional Companion Service)

1. In Railway, click **New Service → GitHub Repo → `fair-trade-data-protocol`**
2. Set **Root Directory** to `zk/risc0-union-prover` (Railway detects `Dockerfile` + `railway.json` automatically)
3. Set environment variables on the worker service:
   - `FTDP_NODE_URL=https://ftdp-node-production.up.railway.app`
   - `FTDP_API_KEY=<your operator API key matching ftdp-node>`
   - `FTDP_PROVE_INTERVAL_SEC=900` (proves every 15 minutes)
4. On `ftdp-node`, set:
   - `FTDP_API_KEY=<same operator API key>`
   - `FTDP_ZK_SRS_SEED=<64-hex persistent seed>`
   - `FTDP_RISC0_IMAGE_ID=<imageId printed on startup by the worker>`

## Local Single-Shot Proving

```bash
curl -L https://risczero.com/install | bash && rzup install
cargo run --release --bin ftdp-risc0-prover -- epoch-witness.json receipt.json
```
