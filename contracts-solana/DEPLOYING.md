# Deploying Your Own FTDP Instance

FTDP's canonical live Solana programs are deployed on **Mainnet-Beta** and **Devnet** (see [`contracts-solana/README.md`](./README.md)). If you are deploying your own independent Data Union programs, generate your own program keypairs so you control the program IDs and upgrade authority.

## Canonical FTDP Deployments

| Program | Mainnet-Beta ID | Devnet ID | Directory |
|---|---|---|---|
| Admin USDC MultiSplitter | `5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK` | `22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh` | `contracts-solana/admin-union` |
| SPL Token-2022 Transfer-Hook MultiSplitter | `7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw` | `9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue` | `contracts-solana/spl-union` |

Mainnet USDC mint: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`

---

## Solana Self-Deployment

Toolchain: Anchor 0.30.1 (`admin-union`), Anchor 0.32.1 (`spl-union`), Agave/Solana CLI (`sBPFv3`), Node 22.

### 1. Generate your own program ID

From `contracts-solana/admin-union` or `contracts-solana/spl-union`:

```sh
yarn install
anchor build          # creates target/deploy/multi_splitter_solana-keypair.json
anchor keys sync      # writes the new ID into declare_id!() and Anchor.toml
anchor build          # rebuild with the new ID
```

Keep `target/deploy/*-keypair.json` safe — it determines your program address.

### 2. Deploy & Transfer Upgrade Authority

Automated CI workflows are provided in `.github/workflows/solana-mainnet-deploy.yml` and `.github/workflows/solana-devnet-deploy.yml`. For manual deployment:

```sh
anchor deploy --provider.cluster mainnet
solana program set-upgrade-authority <YOUR_PROGRAM_ID> --new-upgrade-authority <SQUADS_V4_MULTISIG>
# or make immutable after external audit:
solana program set-upgrade-authority <YOUR_PROGRAM_ID> --final
```

### 3. Configure Environment Variables

- **`ftdp-node`** (`node/`): set `FTDP_SOLANA_CLUSTER`, `FTDP_SOLANA_ADMIN_UNION_PROGRAM_ID`, `FTDP_SOLANA_SPL_UNION_PROGRAM_ID`, and `FTDP_SOLANA_USDC_MINT`.
- **`spl-union/scripts/`**:
  - `deploy-splitter.ts`: set `FTDP_SOLANA_OWNER` and `FTDP_SPLIT_MINTS` (e.g. mainnet USDC mint).
  - `deploy-devnet.ts`: set `FTDP_SOLANA_RECIPIENT`.
  - `transfer.ts`: set `FTDP_SPLITTER_PROGRAM_ID`.

### 4. Verify on Devnet

```sh
node contracts-solana/scripts/test-devnet-e2e.mjs
node contracts-solana/scripts/test-devnet-spl-e2e.mjs
```

---

## Optional EVM Deployment (`contracts/`)

```sh
cd contracts
npm run compile:solc
node scripts/deploy-live-evm.js --network gnosisChiado --with-3tier-union --dry-run
node scripts/deploy-live-evm.js --network gnosisChiado --with-3tier-union
```

For mainnet EVM deployments (`gnosis` or `mainnet`), `FTDF_MULTISIG_ADDRESS` (distinct from deployer EOA) and `USDC_ADDRESS` are strictly required.

---

## Checklist Before Production Funds

- [ ] Program IDs / contract addresses updated in `@ftdp/sdk`, `node/`, and `apps/portal/`
- [ ] Upgrade authority / ownership transferred to a Squads v4 / Gnosis Safe multisig
- [ ] Initialized `SplitterInfo` PDA addresses (not bare Program IDs) configured for live unions
- [ ] Independent external security review completed (`docs/SECURITY-AUDIT-BRIEF.md`)
