# FTDP RISC Zero zkVM Data Union Prover (`zk/risc0-union-prover`)

Open-source MIT Rust RISC Zero zkVM workspace that mathematically proves each Fair Trade Data Union epoch satisfies:
1. **`pii_fields == 0`** across every record in the batch (fail-closed inside the zkVM circuit),
2. **Explicit opt-in consent** committed to the Data Union's **Consent Merkle Root**, and
3. **Honest per-contributor USDC share weight calculation** (`share_weights_root` committed to the public `UnionEpochJournal`).

## Proving Locally or via RISC Zero Bonsai / Boundless

```bash
# 1. Install RISC Zero toolchain (once)
curl -L https://risczero.com/install | bash
rzup install

# 2. Prove a Data Union epoch into a compact ~260-byte Groth16 SNARK receipt
BONSAI_API_KEY=<your-key> BONSAI_API_URL=https://api.bonsai.xyz \
  cargo run --release --bin ftdp-risc0-prover -- epoch-witness.json receipt.json --groth16

# 3. Publish the verified Groth16 receipt to ftdp-node (automatically picked up by all Browser Light Verification Nodes!)
curl -X POST https://ftdp-node-production.up.railway.app/v1/zk/receipts \
  -H "Content-Type: application/json" \
  -H "x-ftdp-api-key: $FTDP_API_KEY" \
  -d @receipt.json
```

Browser Light Verification Nodes (**Fair Trade Data Passport v1.2.0+**) independently recompute the official RISC Zero `ReceiptClaim` digest (`risc0.ReceiptClaim` + `risc0.Output`) in WebCrypto SHA-256 and check `piiFields === 0` + pinned `imageId` every 10 minutes.
