import { SolanaShareUpdate, SolanaUnionBinding } from "./types";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, bigint>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, BigInt(idx)])
);
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

export function decodeBase58(input: string): Buffer {
  if (!input || typeof input !== "string") {
    throw new Error("Empty base58 string");
  }
  let num = 0n;
  for (const ch of input) {
    const digit = BASE58_MAP.get(ch);
    if (digit === undefined) {
      throw new Error(`Invalid base58 character: ${ch}`);
    }
    num = num * 58n + digit;
  }

  let leadingZeros = 0;
  for (const ch of input) {
    if (ch === "1") leadingZeros += 1;
    else break;
  }

  let hex = num === 0n ? "" : num.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  const body = hex ? Buffer.from(hex, "hex") : Buffer.alloc(0);
  return Buffer.concat([Buffer.alloc(leadingZeros, 0), body]);
}

export function encodeBase58(buf: Buffer | Uint8Array): string {
  const bytes = Buffer.from(buf);
  let num = bytes.length ? BigInt("0x" + bytes.toString("hex")) : 0n;
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

/**
 * Validates that a string is a valid Base58-encoded 32-byte Solana public key.
 */
export function isValidSolanaPubkey(addr: string): boolean {
  if (typeof addr !== "string" || !BASE58_RE.test(addr)) return false;
  try {
    return decodeBase58(addr).length === 32;
  } catch {
    return false;
  }
}

export interface SolanaInstructionPlan {
  programId: string;
  cluster: SolanaUnionBinding["cluster"];
  variant: SolanaUnionBinding["variant"];
  instruction: "add_user" | "modify_shares" | "withdraw" | "register";
  args: Record<string, string | number>;
  accounts: Record<string, string>;
  remainingAccounts?: string[];
}

export interface AdminShareUpdateAccounts {
  solBalanceInfoPda?: string;
  solTokenStatsPda?: string;
  vaultTokenAccounts?: string[];
  userInfoPdaByShareholder?: Record<string, string>;
}

/**
 * Builds deterministic Anchor instruction plans matching `contracts-solana/admin-union`
 * (SOL + SPL/USDC via `remaining_accounts`) and `contracts-solana/spl-union` (Token-2022 transfer-hook
 * SOL + SPL/USDC multi-mint splitter) without forcing heavy Solana native bindings into EVM-only bundles.
 */
export class SolanaDataUnionClient {
  constructor(public readonly binding: SolanaUnionBinding) {
    if (!isValidSolanaPubkey(binding.programId)) {
      throw new Error(`Invalid Solana programId: ${binding.programId}`);
    }
    if (!isValidSolanaPubkey(binding.splitterPda)) {
      throw new Error(`Invalid Solana splitterPda: ${binding.splitterPda}`);
    }
  }

  /**
   * Generates `modify_shares` instruction plans for `contracts-solana/admin-union`
   * directly from `ftdp-node` dual-chain metering output.
   * For USDC/SPL splitters, pass `accountOpts.vaultTokenAccounts` (e.g. `[vaultUsdcAta]`)
   * as `remaining_accounts` so `modify_shares` snapshots SPL balances accurately.
   */
  buildAdminShareUpdates(
    ownerPubkey: string,
    updates: SolanaShareUpdate[],
    accountOpts?: AdminShareUpdateAccounts
  ): SolanaInstructionPlan[] {
    if (this.binding.variant === "spl-transfer-hook") {
      throw new Error(
        "buildAdminShareUpdates is only valid for variant 'admin' unions (spl-transfer-hook tracks shares via Token-2022 balances)"
      );
    }
    if (!isValidSolanaPubkey(ownerPubkey)) {
      throw new Error(`Invalid Solana ownerPubkey: ${ownerPubkey}`);
    }
    return updates.map((u) => {
      if (!isValidSolanaPubkey(u.shareholder)) {
        throw new Error(`Invalid Solana shareholder pubkey: ${u.shareholder}`);
      }
      const userInfoPda = accountOpts?.userInfoPdaByShareholder?.[u.shareholder];
      const accounts: Record<string, string> = {
        signer: ownerPubkey,
        splitterInfo: this.binding.splitterPda,
        ...(userInfoPda ? { userInfo: userInfoPda } : {}),
        ...(accountOpts?.solBalanceInfoPda ? { solBalanceInfo: accountOpts.solBalanceInfoPda } : {}),
        ...(accountOpts?.solTokenStatsPda ? { solTokenStats: accountOpts.solTokenStatsPda } : {}),
      };
      return {
        programId: this.binding.programId,
        cluster: this.binding.cluster,
        variant: "admin",
        instruction: "modify_shares",
        args: {
          user: u.shareholder,
          shares: u.shares,
        },
        accounts,
        ...(accountOpts?.vaultTokenAccounts && accountOpts.vaultTokenAccounts.length > 0
          ? { remainingAccounts: accountOpts.vaultTokenAccounts }
          : {}),
      };
    });
  }

  /**
   * Generates a `withdraw` instruction plan (amount = "0" withdraws all available allotment).
   * Supports both `admin-union` (SOL + SPL/USDC via `remainingAccounts: [splitterVaultAta, userTokenAccount, TOKEN_PROGRAM_ID]`)
   * and `spl-union` (SOL + SPL/USDC mints via `tokenIndex` + `remainingAccounts`).
   */
  buildWithdrawPlan(params: {
    userPubkey: string;
    tokenIndex?: number;
    amount?: string;
    userInfoPda?: string;
    solBalanceInfoPda?: string;
    solTokenStatsPda?: string;
    splitterVaultTokenAccount?: string;
    userTokenAccount?: string;
    tokenProgramId?: string;
  }): SolanaInstructionPlan {
    if (!isValidSolanaPubkey(params.userPubkey)) {
      throw new Error(`Invalid Solana userPubkey: ${params.userPubkey}`);
    }
    const splRemaining =
      params.splitterVaultTokenAccount && params.userTokenAccount
        ? [
            params.splitterVaultTokenAccount,
            params.userTokenAccount,
            params.tokenProgramId || SPL_TOKEN_PROGRAM_ID,
          ]
        : undefined;

    if (this.binding.variant === "spl-transfer-hook") {
      if (!this.binding.shareMint) {
        throw new Error("Solana SPL union binding missing shareMint");
      }
      return {
        programId: this.binding.programId,
        cluster: this.binding.cluster,
        variant: "spl-transfer-hook",
        instruction: "withdraw",
        args: {
          tokenIndex: params.tokenIndex ?? 0,
          amount: params.amount ?? "0",
        },
        accounts: {
          signer: params.userPubkey,
          user: params.userPubkey,
          mint: this.binding.shareMint,
          splitterInfo: this.binding.splitterPda,
          ...(params.userInfoPda ? { userInfo: params.userInfoPda } : {}),
          ...(params.solBalanceInfoPda ? { solBalanceInfo: params.solBalanceInfoPda } : {}),
          ...(params.solTokenStatsPda ? { solTokenStats: params.solTokenStatsPda } : {}),
          ...(params.userTokenAccount ? { userTokenAccount: params.userTokenAccount } : {}),
        },
        ...(splRemaining ? { remainingAccounts: splRemaining } : {}),
      };
    }

    return {
      programId: this.binding.programId,
      cluster: this.binding.cluster,
      variant: "admin",
      instruction: "withdraw",
      args: {
        ...(params.tokenIndex !== undefined ? { tokenIndex: params.tokenIndex } : {}),
        amount: params.amount ?? "0",
      },
      accounts: {
        signer: params.userPubkey,
        user: params.userPubkey,
        splitterInfo: this.binding.splitterPda,
        ...(params.userInfoPda ? { userInfo: params.userInfoPda } : {}),
        ...(params.solBalanceInfoPda ? { solBalanceInfo: params.solBalanceInfoPda } : {}),
        ...(params.solTokenStatsPda ? { solTokenStats: params.solTokenStatsPda } : {}),
        ...(params.userTokenAccount ? { userTokenAccount: params.userTokenAccount } : {}),
      },
      ...(splRemaining ? { remainingAccounts: splRemaining } : {}),
    };
  }
}
