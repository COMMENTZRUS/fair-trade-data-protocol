import {
  ETH_MAINNET_USDC_ADDRESS,
  SOLANA_DEVNET_PROGRAMS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
} from "./lib/constants";
import { DataUnion, Deployment, UsdcPayoutRail } from "./lib/types";

export {
  ETH_MAINNET_USDC_ADDRESS,
  SOLANA_DEVNET_PROGRAMS,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
};
export type { DataUnion, Deployment, UsdcPayoutRail };

export const DEMO_DEPLOYMENTS: Deployment[] = [
  {
    id: "0x8a4e3f6e4d3a7f5f2b1c9e8d7a6f5e4d3c2b1a0987654321fedcba9876543210",
    organizationId: "org-panorama",
    name: "Panorama Web (Flagship App Deployment)",
    adminAddress: SOLANA_MAINNET_PROGRAMS.deployer,
    payoutRail: "solana-usdc",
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
    adminAddress: SOLANA_MAINNET_PROGRAMS.deployer,
    payoutRail: "solana-usdc",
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
    name: "Panorama Behavioral & Shopping Intent",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: "",
      variant: "admin",
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [DEMO_DEPLOYMENTS[0].id, DEMO_DEPLOYMENTS[1].id],
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: "",
      variant: "admin",
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [DEMO_DEPLOYMENTS[0].id],
  },
  {
    id: "du_topnews_crypto_pulse",
    name: "News, Media & Crypto Pulse",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: "",
      variant: "admin",
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [DEMO_DEPLOYMENTS[1].id],
  },
  {
    id: "du_ecommerce_shopping_intent",
    name: "E-Commerce & Shopping Intent",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: "",
      variant: "admin",
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [DEMO_DEPLOYMENTS[0].id],
  },
  {
    id: "du_ugc_creator_trends",
    name: "Creator & Community Trends",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
      splitterPda: "",
      variant: "admin",
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [DEMO_DEPLOYMENTS[0].id],
  },
];
