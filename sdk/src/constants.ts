import { OptInFlagDefinition } from "./types";

export const SOLANA_MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const ETH_MAINNET_USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

export const SOLANA_MAINNET_PROGRAMS = {
  cluster: "mainnet-beta" as const,
  settlementCurrency: "USDC" as const,
  usdcMint: SOLANA_MAINNET_USDC_MINT,
  ethereumUsdcAddress: ETH_MAINNET_USDC_ADDRESS,
  deployer: "F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP",
  upgradeAuthority: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
  adminUnion: {
    programId: "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
    deployTx: "t8mtCpkQLrKLBXWmNH7cNfSqhfhSrfTZXxhB4dWs6R5M4Jk582CxjHcpkDhckFEsu93KS6kViFu2JVMuSoywbnX",
    solscanUrl: "https://solscan.io/account/5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK",
  },
  splUnion: {
    programId: "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
    deployTx: "52prNA7JfGBiTKVR7mk1FYLhQwtWbJt5qgv66oSDHZk6rVQxicoGUvHF6XmCNieXNnykDhc5BnbsEwrP4ppvfqwi",
    solscanUrl: "https://solscan.io/account/7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
  },
} as const;

export const SOLANA_DEVNET_PROGRAMS = {
  cluster: "devnet" as const,
  deployer: "BAXfj2RNPgi5oyoDtm1T4gagZ9ZRh2xvuf5nAQ3enY5Q",
  adminUnion: {
    programId: "22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh",
    deployTx: "5LpvsvaurB3urqXbzo797Aot5rLd1npgFNFRWwjd22hZpm4GWTYczeDoh54eYaumGTDTmgvzLoV4BofuMh9nm8Uw",
    solscanUrl: "https://solscan.io/account/22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh?cluster=devnet",
  },
  splUnion: {
    programId: "9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue",
    deployTx: "2mSmMRgSx8ro9bK2dWYQH97ZpJgknnpc3wjmeBNrwCdD8jAdwbo7csxGxaShPVv9GcmCLFWLoBoAUrtt3vW9dbSJ",
    solscanUrl: "https://solscan.io/account/9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue?cluster=devnet",
  },
} as const;

export const STANDARD_CONSENT_FLAG_DEFINITIONS: readonly OptInFlagDefinition[] = [
  { bit: 0, mask: "1", name: "Analytics", description: "Anonymous usage telemetry" },
  { bit: 1, mask: "2", name: "News Data Union", description: "Share de-identified reading & curation signals" },
  { bit: 2, mask: "4", name: "AI Training", description: "License anonymized signals to AI labs" },
  { bit: 3, mask: "8", name: "Ad Personalization", description: "Fair Trade Data Ad Network preferences" },
  { bit: 4, mask: "16", name: "Karma Reputation", description: "Portable cross-app comment & rating karma" },
];
