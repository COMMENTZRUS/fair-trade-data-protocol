import { isAddress } from "ethers";
import { isValidSolanaPubkey } from "./solana";
import { OptInFlagDefinition, UsdcPayoutRail } from "./types";

export const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
export const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function isValidBytes32(value: unknown): value is string {
  return typeof value === "string" && BYTES32_RE.test(value);
}

export function isValidPayoutWallet(rail: UsdcPayoutRail, address: string): boolean {
  const trimmed = typeof address === "string" ? address.trim() : "";
  if (!trimmed) return false;
  if (rail === "ethereum-usdc") return isAddress(trimmed);
  if (rail === "solana-usdc") return isValidSolanaPubkey(trimmed);
  return false;
}

export function normalizeOptInFlags(
  rawFlags: ReadonlyArray<{ bit: unknown; name?: unknown; description?: unknown }>
): OptInFlagDefinition[] {
  if (!Array.isArray(rawFlags)) {
    throw new Error("flags must be an array");
  }
  const seenBits = new Set<number>();
  return rawFlags.map((f) => {
    const bit = Number(f?.bit);
    if (!Number.isInteger(bit) || bit < 0 || bit > 255) {
      throw new Error(`Invalid consent flag bit: ${String(f?.bit)} (must be an integer 0..255)`);
    }
    if (seenBits.has(bit)) {
      throw new Error(`Duplicate consent flag bit: ${bit}`);
    }
    seenBits.add(bit);
    return {
      bit,
      mask: (1n << BigInt(bit)).toString(),
      name: String(f?.name || "").trim(),
      description: String(f?.description || "").trim(),
    };
  });
}

export function normalizeDomainInput(input: string): string {
  let cleaned = String(input || "").trim().toLowerCase();
  cleaned = cleaned.replace(/^https?:\/\//, "");
  cleaned = cleaned.split("/")[0].split(":")[0].replace(/\.$/, "");
  if (!HOSTNAME_RE.test(cleaned)) {
    throw new Error(`Invalid domain name: "${input}"`);
  }
  return cleaned;
}
