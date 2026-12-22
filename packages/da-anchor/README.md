# `@ftdp/da-anchor` v1.0.0

Zero-runtime-dependency TypeScript utilities unifying **Arweave ANS-104 Turbo uploads**, **Solana SPL Memo v2 epoch anchoring**, and **RFC-6962 domain-separated SHA-256 Merkle receipts** across Fair Trade Data Protocol (FTDP), Comment Protocol, and Panorama.

## Subpath Exports

- `@ftdp/da-anchor` — Everything combined
- `@ftdp/da-anchor/arweave` — ANS-104 Solana Ed25519 DataItem signing, Avro tag encoding, SHA-384 `deepHash`, ArDrive Turbo uploader with response-ID verification, bounded `fetchJsonFromArweave`
- `@ftdp/da-anchor/solana-memo` — SPL Memo v2 formatting (566-byte guard), Base58 / compact-u16 codecs, legacy transaction builder/signer, RPC broadcast helpers
- `@ftdp/da-anchor/merkle` — RFC-6962 (`0x00` leaf / `0x01` node) Merkle tree, proof generation, timing-safe verification, and receipt builder

Dual ESM + CJS with TypeScript `.d.ts` declarations. Licensed MIT.
