/**
 * Hardcoded Cryptographic Trust Anchor for Living History App v3.14.0 (MIT)
 *
 * Pinned directly inside the signed browser extension so even a compromised API server
 * CANNOT forge a passing BLS12-381 Groth16 proof, substitute an untrusted verifying key,
 * swap the RISC Zero guest imageId, spoof authorized epoch anchor signers, or swap
 * FTDP's live Solana Mainnet-Beta programs.
 *
 * Generated deterministically from @ftdp/node via `scripts/build-zk-verifier.mjs`.
 */

export const PINNED_RISC0_CLAIM_SPEC = "risc0.ReceiptClaim/v1.2";
export const PINNED_RISC0_GROTH16_SELECTOR = "0x2f34b762";
export const PINNED_RISC0_IMAGE_ID = "0x6dfa017c21b8745ed6bb58104babbaa325e42279e2b066e079060f65fb29e18c";
export const PINNED_GROTH16_CIRCUIT_ID = "ftdp-risc0-claim-zero-pii-v2";
export const PINNED_GROTH16_VK_DIGEST = "0x704c6c0a27c0280242d708777df2c1e2c29a9309b3ec74e2a788ffd59efb28b7";
export const PINNED_GROTH16_SRS_MODE = "deterministic-dev-default";
export const PINNED_GROTH16_SOUNDNESS = "dev-attestation-only";
export const PINNED_GROTH16_TRANSCRIPT_HASH = null;
export const PINNED_GROTH16_CONTRIBUTOR_COUNT = 0;

export const PINNED_GROTH16_VK = {
  "curve": "bls12-381",
  "alpha": {
    "x": "0x6e37ab34740c6c80ddc27fe17d9b716ff4d5717f340e4132c723b2f9b017e98a38189c5fc728c21748cfb8dc9c58582",
    "y": "0xdcbae26a2f24cf3dbad6dd22d7a2b8c7a28ae06224a0ac3ffbacbab4267fbe388bbd33f340c7496f03b1f5d78753ee0"
  },
  "beta": {
    "x": [
      "0xaf6db1301e8aa24d32d6e6bfc69632c0a7e718689530c5cc3aeaa8afcd8e5eb66c39703ca10bcc8d01a69fc690b95a8",
      "0xc8fca70ed92f5a84c9543cd8120fe98d39d5764c67ea8033fc9d726bbb817b8c92a2ad4f11d02eb6af53b74c52222b6"
    ],
    "y": [
      "0x16ab94f0b19e9b4a22b61d10efc0a06c76327e6d784422a7a4b5331e8b0d8778ec4f2d1ef0079c15e57d2980b279f83d",
      "0x76e97b6a20593bdde51322828ffd0c6d249112079210b5c69983104288cec4e9884b4b6c8ab776964b1b9774940d709"
    ]
  },
  "gamma": {
    "x": [
      "0x370b9a61c8514f8c10dbc1b2bd4a9dcf0fa885e98d5596a5f681adf94924f124c0ee3ceca53b1eeead76013f81c1d07",
      "0x8bb8e5bc9026c4a0b502d0e45785a9bb70960fc2d07cf4efcebc250e3ee3c0727ea6ad96e363238b22f7b9cd0a497cb"
    ],
    "y": [
      "0x4e9af19e023ba4e83de73fdd3631f9373ab3f5838150713e786f886e8f0d84e730d710338a1241350419d00a8785e7e",
      "0x109b4bcd79371452b257a031d44a64438f5f4c65a6e8eb5f5f20a3415f20c3964b31a8fc84758e4f76493743881f8000"
    ]
  },
  "delta": {
    "x": [
      "0x103aae1cf75d947641e10f26cfa2624e76545651f991511a6c91e405f6cee66c83c16af1c4e66828e563bdac8ba59a83",
      "0x1868887baf6878b7bd662cc714431f4de96a6c3ac9261b19e6b344d4b86a1402660618337666b8ac56dda53689a9f794"
    ],
    "y": [
      "0x358f71c627a0b3c6fa134837574b17007aa85669e675abb89073b7e3303ba1eac33250b92f5e823280507f00efb2af8",
      "0x3d9f8b2b01e8ddfdd723be51c7eae6c108b7d611fd40cbcd7a05b147ad193023feca836a7149729e9127ac55282dae4"
    ]
  },
  "ic": [
    {
      "x": "0x155311a3bba421cd6e42a7d60821e70e3e3c92c312e3482a71c32eb5153d71ccc5df689d166f157457dbeb443a880ebc",
      "y": "0x122efa4e0260cbe921cdf65c516913332278c7cac2eb3e5aa2ce8872af64ca8995e30e3d876c00173f1126cba2efe24a"
    },
    {
      "x": "0x13b819d65c13a9035ea2e6152fa94c350097a12f67e798b078e1dae14e7e7875e43500c2ce1edd28966b6d79589552ed",
      "y": "0xa3e09f637e38f78536396f19ecc3a954c91eddb48fdf302c528b8c00aeb447e77d408cf18a811c648cef623edd469ff"
    },
    {
      "x": "0x163c7fef44c67c3492bf1dbc26613930a8544e42d7f24ecf7b16505b4925d07cfb5b8e47aa2ac5205cffd9877aa44dfb",
      "y": "0x18b0f5b2dc9a255d315c6dc57a98be7efd0dbc33715716dca22db5590de658efef01bdbd26c4c78b2bbfc9fa3ce05683"
    },
    {
      "x": "0xd9b0b0363a60456c692a062eb408276998845b5d71be429a70e9369933a1c8ebf2b39bb0d8f1f355c5ae9595b12b3ea",
      "y": "0x1509ed0dfd2cb645432c82650419d87a52a9e2f3d20203873d8d8cb6ff6d9c7b0acbd6829e9ab7e4fb83712dbcdd9b2b"
    }
  ]
};

export const PINNED_SOLANA_MAINNET = {
  cluster: "mainnet-beta",
  bpfUpgradeableLoader: "BPFLoaderUpgradeab1e11111111111111111111111",
  adminUnionProgramId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
  splUnionProgramId: "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
  panoramaSplitterPda: "CRQJwDUwACWJLPNTn6aP14RyprA69jiEXUJuGxuUDQdH",
  usdcMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  memoProgramId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  memoPrefix: "ftdp:zk-epoch:v1|",
  authorizedAnchorSigners: [
    "CxJVSqLVDwMEEaWJEH57hrLYdShBSFsYqqNJ3wfj6Uis",
  ],
  rpcs: [
    "https://api.mainnet-beta.solana.com",
    "https://api.tatum.io/v3/blockchain/node/solana-mainnet",
  ],
};

// Optional pinned Ed25519 public key(s) (64-char hex) for Quiet OfferBox catalog verification.
// ftdp-node derives its key per deployment via HKDF(epochNoiseSecret, "ftdp:retargeting-catalog:v1").
// When populated, verifyOfferCatalogSignature fails closed on any unpinned key.
// When empty, signatures are verified on-fetch (catalogPinned: false) rather than bricking OfferBox.
export const PINNED_RETARGETING_CATALOG_PUBKEYS = [
  "560655bad9f4841677a83375abefd5c8590f8096acef1d20bc7f2e07fa4e8beb",
];

// Canonical custom API domain (pre-authorized in manifest.json; ready once Railway custom domain + DNS CNAME are live)
// and active legacy Railway backend URL kept as safe default/fallback until DNS cutover completes.
export const CANONICAL_API_BASE_URL = "https://api.fairtradedata.org";
export const LEGACY_RAILWAY_API_URL = "https://ftdp-node-production.up.railway.app";

// Independent federated ftdp-node / defradb.rs watchtower endpoints cross-checked by the
// Light Verification Node (no WebRTC/P2P gossip; zero user-to-user IP exposure).
// Add verified independent community replica origins here as they come online.
// Note: Do NOT add https://api.fairtradedata.org here once it aliases the Railway backend —
// it is the same operator/origin alias, not an independent watchtower replica.
export const PINNED_FEDERATED_WATCHTOWER_NODES = [
  LEGACY_RAILWAY_API_URL,
];
