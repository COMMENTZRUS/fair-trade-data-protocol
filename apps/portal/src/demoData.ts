export const SOLANA_MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const ETH_MAINNET_USDC_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
export type UsdcPayoutRail = "solana-usdc" | "ethereum-usdc";

export const SOLANA_MAINNET_PROGRAMS = {
  cluster: "mainnet-beta" as const,
  settlementCurrency: "USDC" as const,
  usdcMint: SOLANA_MAINNET_USDC_MINT,
  ethereumUsdcAddress: ETH_MAINNET_USDC_ADDRESS,
  deployer: "F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP",
  upgradeAuthority: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
  adminUnion: {
    programId: "ENHUBZnTAaLhnWhmqBkcJzhiZWpXGZXa6L1e1DBy95FN",
    deployTx: "3tRNf6xMqSxiMLN5b8DP6hB6TR4Q9B6KNSgjWmu92KY1g75Hk4T832ZPwaphVE4rn7ij7UvCV39A5SJCP3haJVNa",
    solscanUrl: "https://solscan.io/account/ENHUBZnTAaLhnWhmqBkcJzhiZWpXGZXa6L1e1DBy95FN",
  },
  splUnion: {
    programId: "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
    deployTx: "52prNA7JfGBiTKVR7mk1FYLhQwtWbJt5qgv66oSDHZk6rVQxicoGUvHF6XmCNieXNnykDhc5BnbsEwrP4ppvfqwi",
    solscanUrl: "https://solscan.io/account/7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw",
  },
};

export const SOLANA_DEVNET_PROGRAMS = {
  cluster: "devnet" as const,
  deployer: "BAXfj2RNPgi5oyoDtm1T4gagZ9ZRh2xvuf5nAQ3enY5Q",
  adminUnion: {
    programId: "5Dp7jJzYJnpUsTj8prsRdVMBbLj3wgBcvNzFMTW83taj",
    deployTx: "5ZVtaSVXJZMHp5eWsjoXwcPLh4w6L7rmFs5ZvCj7HnMMGy5WWgDt9vzUpKwLWGi3myrocBKYiFPqr8Va62nThHPE",
    solscanUrl: "https://solscan.io/account/5Dp7jJzYJnpUsTj8prsRdVMBbLj3wgBcvNzFMTW83taj?cluster=devnet",
  },
  splUnion: {
    programId: "2EyvVisEXxGqySZ58QdWxhAN6HSME8eBSFhKkSc2z5r9",
    deployTx: "5SENtw2XcLgi6Uhq8KgmaMMFhrrzthU3TU9TRB1RLRywge7JrZwuMtqViXYF8xVRnXKMkAVqCkELrzvT8Q5z3knk",
    solscanUrl: "https://solscan.io/account/2EyvVisEXxGqySZ58QdWxhAN6HSME8eBSFhKkSc2z5r9?cluster=devnet",
  },
};

export interface Deployment {
  id: string;
  organizationId: string;
  name: string;
  adminAddress: string;
  payoutRail?: UsdcPayoutRail;
  payoutWallet?: string;
  flags: Array<{ bit: number; mask: string; name: string; description: string }>;
}

export interface DataUnion {
  id: string;
  name: string;
  splitterAddress?: string;
  sharesTokenAddress?: string;
  upstreamSplitterAddress?: string;
  chainMode?: "evm" | "solana" | "dual";
  solana?: {
    cluster: "mainnet-beta" | "devnet" | "localnet";
    programId: string;
    splitterPda: string;
    variant: "admin" | "spl-transfer-hook";
    shareMint?: string;
  };
  kind: "ADMIN_CONTROLLED" | "ERC20_SHARES" | "VOTES_GOVERNED";
  deploymentIds: string[];
}

export interface MarketOffer {
  id: string;
  deploymentId: string;
  dataId: string;
  title: string;
  description: string;
  paymentToken: string;
  pricePerSecond: string;
  minDuration: number;
  maxDuration: number;
  beneficiary: string;
  requiredFlags: string;
  active: boolean;
}

export const DEMO_DEPLOYMENTS: Deployment[] = [
  {
    id: "0x8a4e3f6e4d3a7f5f2b1c9e8d7a6f5e4d3c2b1a0987654321fedcba9876543210",
    organizationId: "org-panorama",
    name: "Panorama Web (Flagship App Deployment)",
    adminAddress: "BAXfj2RNPgi5oyoDtm1T4gagZ9ZRh2xvuf5nAQ3enY5Q",
    flags: [
      { bit: 0, mask: "1", name: "Analytics", description: "Anonymous usage telemetry" },
      { bit: 1, mask: "2", name: "News Data Union", description: "Pool de-identified curation signals" },
      { bit: 2, mask: "4", name: "AI Training", description: "License anonymized signals to AI labs" },
      { bit: 3, mask: "8", name: "Ad Personalization", description: "FTD ethical ad network preferences" },
    ],
  },
  {
    id: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
    organizationId: "org-topnews",
    name: "Top News / TTN Community Boards",
    adminAddress: "BAXfj2RNPgi5oyoDtm1T4gagZ9ZRh2xvuf5nAQ3enY5Q",
    flags: [
      { bit: 0, mask: "1", name: "Analytics", description: "Anonymous usage telemetry" },
      { bit: 1, mask: "2", name: "News Data Union", description: "Pool headline votes & karma signals" },
      { bit: 2, mask: "4", name: "AI Training", description: "License anonymized signals to AI labs" },
      { bit: 4, mask: "16", name: "Karma / Reputation", description: "Web3 discussion board karma union" },
    ],
  },
];

export const DEMO_UNIONS: DataUnion[] = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — Admin MultiSplitter)",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      variant: "admin",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [DEMO_DEPLOYMENTS[0].id, DEMO_DEPLOYMENTS[1].id],
  },
  {
    id: "ftdp-spl-transfer-hook-union-mainnet",
    name: "FTDP Transfer-Hook USDC Data Union (Solana Mainnet-Beta — MultiSplitter)",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
      splitterPda: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
      variant: "spl-transfer-hook",
    },
    kind: "ERC20_SHARES",
    deploymentIds: [DEMO_DEPLOYMENTS[1].id],
  },
];

export const DEMO_OFFERS: MarketOffer[] = [
  {
    id: "1",
    deploymentId: DEMO_DEPLOYMENTS[0].id,
    dataId: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    title: "Open Knowledgebase for Gaming Community + Agentic AI Coaching",
    description:
      "Consented gameplay telemetry, strategy guides, and agentic coaching signals pooled into a Solana Constant-Time MultiSplitter USDC Data Union.",
    paymentToken: "USDC (Solana / Ethereum)",
    pricePerSecond: "10000000",
    minDuration: 86400,
    maxDuration: 31536000,
    beneficiary: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    requiredFlags: "6",
    active: true,
  },
  {
    id: "2",
    deploymentId: DEMO_DEPLOYMENTS[0].id,
    dataId: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    title: "Fair Trade Data Ad Network + Video Streaming via Decentralized Storage",
    description:
      "Consented Streamy view receipts and ethical ad preferences backed by Apache-2.0/MIT Source Network defradb.rs.",
    paymentToken: "USDC (Solana / Ethereum)",
    pricePerSecond: "8000000",
    minDuration: 86400,
    maxDuration: 31536000,
    beneficiary: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
    requiredFlags: "10",
    active: true,
  },
  {
    id: "3",
    deploymentId: DEMO_DEPLOYMENTS[1].id,
    dataId: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    title: "Web 3 Native Discussion Boards for zk Voting + User Karma Data Unions via TTN",
    description:
      "Comment Protocol v1 threads, star ratings, and portable user karma streaming directly into Solana USDC Data Unions.",
    paymentToken: "USDC (Solana / Ethereum)",
    pricePerSecond: "6000000",
    minDuration: 86400,
    maxDuration: 31536000,
    beneficiary: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    requiredFlags: "18",
    active: true,
  },
];
