import crypto from "crypto";

export interface FtdpConsentReceipt {
  format: "FTDP_CONSENT_V1";
  receiptId: string;
  unionId: string;
  contributorCount: number;
  consentRoot: string;
  piiFields: 0;
  schemaHash: string;
  timestamp: number;
  journalDigest: string;
  signature: string;
  buyerActorId?: string;
  amountUsdc?: number;
  licenseType: "x402_query" | "a2a_rfd" | "mcp_query" | "private_union_query";
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

export function sha256Prefixed(input: string): string {
  return `0x${crypto.createHash("sha256").update(input, "utf8").digest("hex")}`;
}

export function computeSchemaHash(schema: Record<string, unknown>): string {
  return sha256Prefixed(stableJson(schema));
}

export function computeJournalDigest(fields: {
  format: "FTDP_CONSENT_V1";
  receiptId: string;
  unionId: string;
  contributorCount: number;
  consentRoot: string;
  piiFields: 0;
  schemaHash: string;
  timestamp: number;
  licenseType: string;
  buyerActorId?: string;
  amountUsdc?: number;
}): string {
  return sha256Prefixed(stableJson(fields));
}

function deriveReceiptSigningKey(signingSecret: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync("sha256", Buffer.from(signingSecret, "utf8"), "ftdp-consent-v1-salt", "ftdp:receipt:hmac-v1", 32)
  );
}

export function signJournalDigest(journalDigest: string, signingSecret: string): string {
  const key = deriveReceiptSigningKey(signingSecret);
  return crypto.createHmac("sha256", key).update(journalDigest, "utf8").digest("hex");
}

export function issueConsentReceipt(params: {
  unionId: string;
  contributorCount: number;
  consentRoot: string;
  schemaHash: string;
  timestamp: number;
  licenseType: FtdpConsentReceipt["licenseType"];
  signingSecret: string;
  buyerActorId?: string;
  amountUsdc?: number;
}): FtdpConsentReceipt {
  const receiptId = `rcpt_${crypto.randomBytes(10).toString("hex")}`;
  const core = {
    format: "FTDP_CONSENT_V1" as const,
    receiptId,
    unionId: params.unionId,
    contributorCount: params.contributorCount,
    consentRoot: params.consentRoot,
    piiFields: 0 as const,
    schemaHash: params.schemaHash,
    timestamp: params.timestamp,
    licenseType: params.licenseType,
    ...(params.buyerActorId ? { buyerActorId: params.buyerActorId } : {}),
    ...(params.amountUsdc !== undefined ? { amountUsdc: params.amountUsdc } : {}),
  };
  const journalDigest = computeJournalDigest(core);
  const signature = signJournalDigest(journalDigest, params.signingSecret);
  return {
    ...core,
    journalDigest,
    signature,
  };
}

export function verifyConsentReceipt(
  receipt: FtdpConsentReceipt,
  signingSecret: string
): { valid: boolean; reason?: string } {
  if (receipt.format !== "FTDP_CONSENT_V1") {
    return { valid: false, reason: "Unsupported receipt format" };
  }
  if (receipt.piiFields !== 0) {
    return { valid: false, reason: "Receipt violates zero-PII invariant (piiFields must be 0)" };
  }
  const recomputedDigest = computeJournalDigest({
    format: receipt.format,
    receiptId: receipt.receiptId,
    unionId: receipt.unionId,
    contributorCount: receipt.contributorCount,
    consentRoot: receipt.consentRoot,
    piiFields: 0,
    schemaHash: receipt.schemaHash,
    timestamp: receipt.timestamp,
    licenseType: receipt.licenseType,
    ...(receipt.buyerActorId ? { buyerActorId: receipt.buyerActorId } : {}),
    ...(receipt.amountUsdc !== undefined ? { amountUsdc: receipt.amountUsdc } : {}),
  });
  if (recomputedDigest !== receipt.journalDigest) {
    return { valid: false, reason: "journalDigest mismatch (receipt tampered)" };
  }
  if (typeof receipt.signature !== "string" || !/^[0-9a-f]{64}$/i.test(receipt.signature)) {
    return { valid: false, reason: "Invalid cryptographic signature format" };
  }
  const expectedSig = signJournalDigest(recomputedDigest, signingSecret);
  const sigBuf = Buffer.from(receipt.signature, "hex");
  const expBuf = Buffer.from(expectedSig, "hex");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: "Invalid cryptographic signature" };
  }
  return { valid: true };
}
