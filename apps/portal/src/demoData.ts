export const SOLANA_MAINNET_PROGRAMS = {
  cluster: "mainnet-beta" as const,
  deployer: "F492nBY4JzRBaYWtM2uXj3v6Eu4twj9tyiHkg5uXrAJP",
  upgradeAuthority: "8myj3W7BjTHfT4UYbHDCsoWvwQhpLHZEgMu5FchzPSui",
  adminUnion: {
    programId: "4oo3DPXPuCiAYEdwatSFi498G1o2ZBCe1uqJmCSBuGSz",
    deployTx: "2jHmw7mQ1oy9tUkifogtciPxHprh9Xpb2tXhpPt4qb2pTpwkQHdPNKoU9rkBpALt4HF9p8xV35q9z99jKkMWJ6Gt",
    solscanUrl: "https://solscan.io/account/4oo3DPXPuCiAYEdwatSFi498G1o2ZBCe1uqJmCSBuGSz",
  },
  splUnion: {
    programId: "412hhEqVzEcx6xhWemRP4TZcaffzensarnnzpCmHXgo9",
    deployTx: "5WUjgW3LfzsHn71AjWQ9X5aYUZKRxrxQEor9Do9nuf9LSeZsxoR1VeHdiphRaWKHAyeTykCNTJPR6wvwgj7UVCxy",
    idlAccount: "Adus2UNX7gxG6r3p1vsM99jFfweGngPBGW8Uyz5sZGkN",
    solscanUrl: "https://solscan.io/account/412hhEqVzEcx6xhWemRP4TZcaffzensarnnzpCmHXgo9",
  },
};

export const SOLANA_DEVNET_PROGRAMS = {
  cluster: "devnet" as const,
  deployer: "BAXfj2RNPgi5oyoDtm1T4gagZ9ZRh2xvuf5nAQ3enY5Q",
  adminUnion: {
    programId: "4bPqi6X1iADz1WwqFXAZyevc543USjE47ujEfRjB43f7",
    deployTx: "FWbo3fpbPQm9pMEA5BVJkWuZ4PcdaeKp6TCPcwBU9icHctSYGn8oTR21TDut4esGnV2fXF8s87vPB4HhpeAbG6B",
    solscanUrl: "https://solscan.io/account/4bPqi6X1iADz1WwqFXAZyevc543USjE47ujEfRjB43f7?cluster=devnet",
  },
  splUnion: {
    programId: "CUD5rXRHyd3t1U5LLMw2v5orcur2i9i9VDi7FmYUw5NF",
    deployTx: "5eoomxWe5LYoBde9JHaJq7kiMgQmHp4QqhyVdaBsNd5uaCix8ZhcFeHbn795o38WYA6dCx5A9KauUW7LzbMk2Fy3",
    solscanUrl: "https://solscan.io/account/CUD5rXRHyd3t1U5LLMw2v5orcur2i9i9VDi7FmYUw5NF?cluster=devnet",
  },
};

export interface Deployment {
  id: string;
  organizationId: string;
  name: string;
  adminAddress: string;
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
    name: "FTDP Token-2022 Transfer-Hook Data Union (Solana Mainnet-Beta — SPL MultiSplitter)",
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
      "Consented gameplay telemetry, strategy guides, and agentic coaching signals pooled into a Solana Constant-Time MultiSplitter Data Union.",
    paymentToken: "USDC (Solana SPL)",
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
    paymentToken: "USDC (Solana SPL)",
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
      "Comment Protocol v1 threads, star ratings, and portable user karma streaming directly into Token-2022 Transfer-Hook Data Unions.",
    paymentToken: "USDC (Solana SPL)",
    pricePerSecond: "6000000",
    minDuration: 86400,
    maxDuration: 31536000,
    beneficiary: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
    requiredFlags: "18",
    active: true,
  },
];
