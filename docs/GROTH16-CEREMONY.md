# FTDP BLS12-381 Groth16 Multi-Party Ceremony Runbook

This runbook rotates FTDP's browser-verifiable BLS12-381 Groth16 setup from the default dev seed (`soundness: "dev-attestation-only"`) to a multi-party toxic-waste-free setup (`soundness: "ceremony-groth16"`).

> **Important:** Rotating `FTDP_ZK_CEREMONY_KEY_PATH` changes the Groth16 verifying key (`vkDigest`) pinned inside the Living History Chrome and Firefox extensions. Only switch live Railway **after** coordinating the updated extension ZIP upload to the Chrome Web Store and Mozilla Add-ons.

## How the Trust Model Works
Using [`node/scripts/groth16-mpc-ceremony.mjs`](../node/scripts/groth16-mpc-ceremony.mjs), each independent participant contributes fresh randomness (`alpha`, `beta`, `gamma`, `delta`, `tau`) sequentially and attaches:
- Fiat-Shamir Schnorr proofs of knowledge bound to `prevTranscriptHash` and their label
- BLS12-381 pairing ratio proofs linking `round k-1 -> round k`

No secret scalar is ever written to disk. As long as **at least 1 participant** is honest and wipes their local memory, no single operator can forge proofs.

## Step 1 — Run the Ceremony (3+ Independent Machines Recommended)
```bash
# Coordinator creates genesis transcript (no secrets)
node node/scripts/groth16-mpc-ceremony.mjs init --out round-0.json

# Participant 1 (on machine 1)
node node/scripts/groth16-mpc-ceremony.mjs contribute \
  --in round-0.json --out round-1.json --label "steward-1"

# Participant 2 (on machine 2)
node node/scripts/groth16-mpc-ceremony.mjs contribute \
  --in round-1.json --out round-2.json --label "steward-2"

# Participant 3 (on machine 3)
node node/scripts/groth16-mpc-ceremony.mjs contribute \
  --in round-2.json --out round-3.json --label "steward-3"
```

## Step 2 — Independently Verify & Finalize
Anyone can verify the complete hash chain, Schnorr PoKs, and all pairing consistency checks:
```bash
node node/scripts/groth16-mpc-ceremony.mjs verify --in round-3.json

node node/scripts/groth16-mpc-ceremony.mjs finalize \
  --in round-3.json \
  --out /secure/ftdp-groth16-ceremony-keypair.json \
  --min-contributors 3
```
Publish `round-3.json` (contains only public group elements & transcript hashes) alongside the final `vkDigest`.

## Step 3 — Activate on Railway & Republish Extensions
1. Store `ftdp-groth16-ceremony-keypair.json` on your persistent Railway volume (mode `0600`).
2. Set `FTDP_ZK_CEREMONY_KEY_PATH=/data/ftdp-groth16-ceremony-keypair.json` on Railway.
3. Rebuild the pinned extension verifier using the finalized keypair:
   ```bash
   FTDP_ZK_CEREMONY_KEY_PATH=/secure/ftdp-groth16-ceremony-keypair.json \
     node apps/passport-extension/scripts/build-zk-verifier.mjs
   node apps/passport-extension/scripts/build-zips.mjs
   ```
4. Upload the updated Living History ZIPs to Chrome Web Store and Mozilla Add-ons.
5. Set `FTDP_RISC0_IMAGE_ID=<0x... pinned 32-byte guest imageId>` (required whenever strict mode is enabled; see `risc0Verifier.ts`), and optionally `FTDP_ZK_MIN_CONTRIBUTORS=3`. Once live, set `FTDP_ZK_STRICT_CEREMONY=true` and `FTDP_ZK_DISALLOW_DEV_DEFAULT=true` on Railway to permanently fail closed if the ceremony file, metadata, or pinned imageId is ever missing.
