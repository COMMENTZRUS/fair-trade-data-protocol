import { ConsentFlagDefinition } from "./types";

export const SOLANA_MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const ETH_MAINNET_USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

export const CANONICAL_API_DOMAIN_URL = "https://api.fairtradedata.org";
export const LEGACY_RAILWAY_NODE_URL = "https://ftdp-node-production.up.railway.app";

export const ENTERPRISE_CONTACT_EMAIL = "unstoppablecodeventurestudio@gmail.com";
export const ENTERPRISE_CONSENT_MAILTO =
  "mailto:unstoppablecodeventurestudio@gmail.com?subject=FTDP%20Enterprise%20Consent%20(150%2C000%2B%20records%2Fmo)";
export const ENTERPRISE_DATA_UNION_MAILTO =
  "mailto:unstoppablecodeventurestudio@gmail.com?subject=FTDP%20Enterprise%20Data%20Union%20Invoice";

export const DEFAULT_NODE_URL =
  (import.meta.env.VITE_FTDP_API_URL as string) ||
  (import.meta.env.VITE_FTDP_NODE_URL as string) ||
  LEGACY_RAILWAY_NODE_URL;

export const DOCS_API_BASE_URL =
  (import.meta.env.VITE_FTDP_API_URL as string) || CANONICAL_API_DOMAIN_URL;

export const GITHUB_URL =
  (import.meta.env.VITE_FTDP_GITHUB_URL as string) ||
  "https://github.com/COMMENTZRUS/fair-trade-data-protocol";

export const DEVNET_E2E_PAYOUT_TX_URL =
  "https://solscan.io/tx/5TT2nLNkonUKXG2XEi6mma6KhxAiWqg7du2VcQQHBP9PyShaXNAG2pWSsRkMM9BMyjsEqpNJ8yHQWLrJisjHrUUv?cluster=devnet";

export const LIVE_ZK_VALIDIUM_PROOFS = {
  arweaveReceiptTxId: "_yFD1xRBZ7VFGNSSEwQ2SCe-z5tNtZuxL3ApSvkvLw0",
  arweaveReceiptUrl: "https://arweave.net/_yFD1xRBZ7VFGNSSEwQ2SCe-z5tNtZuxL3ApSvkvLw0",
  solanaDualAnchorTx:
    "4qnknogapQEdoNwk9DuM1DvRosLLmiuZ3iZvP7U75ne3AgUefcqSWEuMAXxyJSESQcrwUTPfCsY4UbamLQTC47oN",
  solanaDualAnchorUrl:
    "https://solscan.io/tx/4qnknogapQEdoNwk9DuM1DvRosLLmiuZ3iZvP7U75ne3AgUefcqSWEuMAXxyJSESQcrwUTPfCsY4UbamLQTC47oN",
};

export const SOLANA_MAINNET_PROGRAMS = {
  cluster: "mainnet-beta" as const,
  settlementCurrency: "USDC" as const,
  usdcMint: SOLANA_MAINNET_USDC_MINT,
  ethereumUsdcAddress: ETH_MAINNET_USDC_ADDRESS,
  deployer: "F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP",
  upgradeAuthority: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
  adminUnion: {
    programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
    deployTx:
      "t8mtCpkQLrKLBXWmNH7cNfSqhfhSrfTZXxhB4dWs6R5M4Jk582CxjHcpkDhckFEsu93KS6kViFu2JVMuSoywbnX",
    solscanUrl: "https://solscan.io/account/5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
  },
  splUnion: {
    programId: "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
    deployTx:
      "52prNA7JfGBiTKVR7mk1FYLhQwtWbJt5qgv66oSDHZk6rVQxicoGUvHF6XmCNieXNnykDhc5BnbsEwrP4ppvfqwi",
    solscanUrl: "https://solscan.io/account/7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
  },
};

export const SOLANA_DEVNET_PROGRAMS = {
  cluster: "devnet" as const,
  deployer: "BAXfj2RNPgi5oyoDtm1T4gagZ9ZRh2xvuf5nAQ3enY5Q",
  adminUnion: {
    programId: "22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh",
    deployTx:
      "5LpvsvaurB3urqXbzo797Aot5rLd1npgFNFRWwjd22hZpm4GWTYczeDoh54eYaumGTDTmgvzLoV4BofuMh9nm8Uw",
    solscanUrl:
      "https://solscan.io/account/22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh?cluster=devnet",
  },
  splUnion: {
    programId: "9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue",
    deployTx:
      "2mSmMRgSx8ro9bK2dWYQH97ZpJgknnpc3wjmeBNrwCdD8jAdwbo7csxGxaShPVv9GcmCLFWLoBoAUrtt3vW9dbSJ",
    solscanUrl:
      "https://solscan.io/account/9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue?cluster=devnet",
  },
};

export const STANDARD_CONSENT_FLAGS: ConsentFlagDefinition[] = [
  {
    bit: 0,
    name: "Analytics",
    description: "De-identified page views, scroll depth, and session telemetry",
  },
  {
    bit: 1,
    name: "News Data Union",
    description: "Pool zero-PII reading topics & curation signals into the independent publisher News Data Union",
  },
  {
    bit: 2,
    name: "AI Training",
    description: "License anonymized non-PII behavioral datasets to AI labs",
  },
  {
    bit: 3,
    name: "Ad Personalization",
    description: "Panorama Protocol privacy-safe behavioral ad cohorts",
  },
  {
    bit: 4,
    name: "Karma / Reputation",
    description: "Portable Web3 discussion & community reputation signals",
  },
];

export const DEFAULT_CONSENT_BITS: number[] = [0, 1, 3];

export const CHART_COLORS = [
  "#E49C30",
  "#124E73",
  "#16A34A",
  "#0EA5E9",
  "#8B5CF6",
  "#64748B",
];

export function computeFlagMask(bits: number[]): string {
  return bits.reduce((acc, b) => acc | (1n << BigInt(b)), 0n).toString();
}
