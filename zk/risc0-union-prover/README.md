# FTDP Hybrid ZK Prover on Railway (`zk/risc0-union-prover`)

**100% self-hosted on Railway — zero Boundless, zero Bonsai, zero GPU required.**

FTDP runs a **Hybrid ZK Architecture** entirely inside Railway:
1. **Live Railway BLS12-381 Groth16 Epoch Prover (`node/src/agentic/groth16Prover.ts`)** — built directly into `ftdp-node` (~50 MB RAM, < 50 ms per union). Automatically proves every Data Union's canonical RISC Zero `ReceiptClaim` digest (`piiFields == 0` enforced in R1CS) into a compact **196-byte BLS12-381 Groth16 proof** (`groth16Verified: true`) for instant Browser Light Node verification.
2. **Self-Hosted Railway RISC Zero zkVM STARK Worker (`zk/risc0-union-prover`)** — executes the full Rust guest circuit (`verify_and_aggregate_epoch`) in pure CPU **Succinct STARK** mode (`ProverOpts::succinct()`, zero Docker-in-Docker) and publishes verified STARK receipts to `POST /v1/zk/receipts`, upgrading unions to `proofMode: "hybrid-risc0-stark+groth16"`.

## Deploy the Rust RISC Zero STARK Worker on Railway (Optional Companion Service)

1. In Railway, click **New Service → GitHub Repo → `fair-trade-data-protocol`**
2. Set **Root Directory** to `zk/risc0-union-prover` (Railway detects `Dockerfile` + `railway.json` automatically)
3. Set environment variables:
   - `FTDP_NODE_URL=https://ftdp-node-production.up.railway.app`
   - `FTDP_API_KEY=<your operator API key>`
   - `FTDP_PROVE_INTERVAL_SEC=900` (proves every 15 minutes)
4. Also set `FTDP_RISC0_IMAGE_ID` on `ftdp-node` to the `imageId` printed on startup by the worker so the pinned guest ELF matches exactly.

## Local Single-Shot Proving

```bash
curl -L https://risczero.com/install | bash && rzup install
cargo run --release --bin ftdp-risc0-prover -- epoch-witness.json receipt.json
```
