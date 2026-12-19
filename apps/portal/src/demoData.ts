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
    name: "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — Admin MultiSplitter)",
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
    name: "Verified AI Training & RAG Data Union (Solana Mainnet-Beta — USDC MultiSplitter)",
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
    id: "ftdp-spl-transfer-hook-union-mainnet",
    name: "FTDP Transfer-Hook USDC Data Union (Solana Mainnet-Beta — MultiSplitter)",
    chainMode: "solana",
    solana: {
      cluster: "mainnet-beta",
      programId: SOLANA_MAINNET_PROGRAMS.splUnion.programId,
      splitterPda: "",
      variant: "spl-transfer-hook",
      payoutMint: SOLANA_MAINNET_USDC_MINT,
      payoutSymbol: "USDC",
    },
    kind: "ERC20_SHARES",
    deploymentIds: [DEMO_DEPLOYMENTS[1].id],
  },
];
