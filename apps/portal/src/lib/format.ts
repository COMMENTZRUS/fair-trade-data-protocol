import { ethers } from "ethers";
import { UsdcPayoutRail } from "./types";

const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Strips protocol, optional www. prefix (when stripWww is true), path, port, and trailing dot.
 * Returns normalized lowercase hostname or null if invalid.
 */
export function normalizeDomainInput(raw: string, stripWww = false): string | null {
  let cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "");
  if (stripWww) {
    cleaned = cleaned.replace(/^www\./, "");
  }
  cleaned = cleaned.split("/")[0].split(":")[0].replace(/\.$/, "");
  if (!cleaned || !HOSTNAME_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function slugify(input: string, fallback = "site"): string {
  return (
    input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || fallback
  );
}

export function truncateAddress(value: string, head = 6, tail = 4): string {
  if (!value) return "";
  if (tail <= 0) {
    return value.length <= head + 3 ? value : `${value.slice(0, head)}...`;
  }
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

export function formatRelativeTime(tsSec: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 45) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function isValidEvmAddress(addr: string): boolean {
  const trimmed = addr.trim();
  if (!trimmed) return false;
  try {
    return ethers.isAddress(trimmed);
  } catch {
    return false;
  }
}

export function isValidSolanaAddress(addr: string): boolean {
  return BASE58_RE.test(addr.trim());
}

export function isValidPayoutWallet(rail: UsdcPayoutRail, addr: string): boolean {
  const trimmed = addr.trim();
  if (!trimmed) return true; // optional wallet
  return rail === "ethereum-usdc" ? isValidEvmAddress(trimmed) : isValidSolanaAddress(trimmed);
}
