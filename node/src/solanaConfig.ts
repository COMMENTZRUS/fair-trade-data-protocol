import { isValidSolanaPubkey, SOLANA_MAINNET_PROGRAMS, SOLANA_MAINNET_USDC_MINT } from "@ftdp/sdk";

export type SolanaClusterMode = "mainnet-beta" | "devnet" | "localnet";

export interface ResolvedSolanaUnionConfig {
  cluster: SolanaClusterMode;
  adminPid: string;
  adminSplitterPda: string;
  splPid: string;
  splSplitterPda?: string;
  splShareMint?: string;
  usdcMint: string;
}

/**
 * Resolves and validates Solana Data Union program & PDA bindings at node startup.
 *
 * Fail-fast invariant: In `mainnet-beta` mode, `FTDP_SOLANA_ADMIN_SPLITTER_PDA` MUST be an
 * explicitly configured, valid Solana public key distinct from the executable `adminPid`
 * (and if `FTDP_SOLANA_SPL_SPLITTER_PDA` is provided, it MUST be distinct from `splPid`).
 * Never silently falls back to bare executable Program IDs on mainnet-beta.
 */
export function resolveSolanaUnionConfig(
  env: NodeJS.ProcessEnv = process.env
): ResolvedSolanaUnionConfig {
  const cluster = (env.FTDP_SOLANA_CLUSTER || SOLANA_MAINNET_PROGRAMS.cluster) as SolanaClusterMode;
  const adminPid =
    (env.FTDP_SOLANA_ADMIN_UNION_PROGRAM_ID || SOLANA_MAINNET_PROGRAMS.adminUnion.programId).trim();
  const splPid =
    (env.FTDP_SOLANA_SPL_UNION_PROGRAM_ID || SOLANA_MAINNET_PROGRAMS.splUnion.programId).trim();
  const usdcMint = (env.FTDP_SOLANA_USDC_MINT || SOLANA_MAINNET_USDC_MINT).trim();
  const rawAdminPda = (env.FTDP_SOLANA_ADMIN_SPLITTER_PDA || "").trim();
  const rawSplPda = (env.FTDP_SOLANA_SPL_SPLITTER_PDA || "").trim();
  const splShareMint = (env.FTDP_SOLANA_SPL_SHARE_MINT || "").trim() || undefined;

  if (!isValidSolanaPubkey(adminPid)) {
    throw new Error(`Invalid FTDP_SOLANA_ADMIN_UNION_PROGRAM_ID: "${adminPid}"`);
  }
  if (!isValidSolanaPubkey(splPid)) {
    throw new Error(`Invalid FTDP_SOLANA_SPL_UNION_PROGRAM_ID: "${splPid}"`);
  }

  if (cluster === "mainnet-beta") {
    if (!rawAdminPda) {
      throw new Error(
        "FTDP_SOLANA_ADMIN_SPLITTER_PDA is required when FTDP_SOLANA_CLUSTER=mainnet-beta. " +
          "Refusing to fall back to executable programId; configure an initialized SplitterInfo PDA."
      );
    }
    if (!isValidSolanaPubkey(rawAdminPda) || rawAdminPda === adminPid) {
      throw new Error(
        `Invalid FTDP_SOLANA_ADMIN_SPLITTER_PDA="${rawAdminPda}": must be a valid initialized SplitterInfo PDA distinct from programId (${adminPid}).`
      );
    }
    if (rawSplPda && (!isValidSolanaPubkey(rawSplPda) || rawSplPda === splPid)) {
      throw new Error(
        `Invalid FTDP_SOLANA_SPL_SPLITTER_PDA="${rawSplPda}": must be a valid initialized SplitterInfo PDA distinct from programId (${splPid}).`
      );
    }
    if (splShareMint && !rawSplPda) {
      throw new Error(
        "FTDP_SOLANA_SPL_SPLITTER_PDA is required in mainnet-beta mode when FTDP_SOLANA_SPL_SHARE_MINT is set."
      );
    }
    return {
      cluster,
      adminPid,
      adminSplitterPda: rawAdminPda,
      splPid,
      splSplitterPda: rawSplPda || undefined,
      splShareMint,
      usdcMint,
    };
  }

  // Devnet / localnet: still reject explicitly malformed PDAs if provided
  if (rawAdminPda && !isValidSolanaPubkey(rawAdminPda)) {
    throw new Error(`Invalid FTDP_SOLANA_ADMIN_SPLITTER_PDA: "${rawAdminPda}"`);
  }
  if (rawSplPda && !isValidSolanaPubkey(rawSplPda)) {
    throw new Error(`Invalid FTDP_SOLANA_SPL_SPLITTER_PDA: "${rawSplPda}"`);
  }
  return {
    cluster,
    adminPid,
    adminSplitterPda: rawAdminPda || adminPid,
    splPid,
    splSplitterPda: rawSplPda || splPid,
    splShareMint,
    usdcMint,
  };
}
