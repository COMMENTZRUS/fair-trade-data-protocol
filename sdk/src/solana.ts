import crypto from "crypto";
import { SOLANA_DEVNET_PROGRAMS, SOLANA_MAINNET_PROGRAMS } from "./constants";
import { SolanaShareUpdate, SolanaUnionBinding } from "./types";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, bigint>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, BigInt(idx)])
);
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SPL_TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SPL_MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const BPF_LOADER_PROGRAM_ID = "BPFLoader2111111111111111111111111111111111";
export const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = "BPFLoaderUpgradeab1e11111111111111111111111";

export const KNOWN_SOLANA_PROGRAM_IDS: ReadonlySet<string> = new Set([
  SYSTEM_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SPL_MEMO_PROGRAM_ID,
  BPF_LOADER_PROGRAM_ID,
  BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
  SOLANA_MAINNET_PROGRAMS.adminUnion.programId,
  SOLANA_MAINNET_PROGRAMS.splUnion.programId,
  SOLANA_DEVNET_PROGRAMS.adminUnion.programId,
  SOLANA_DEVNET_PROGRAMS.splUnion.programId,
]);

export function decodeBase58(input: string): Buffer {
  if (!input || typeof input !== "string") {
    throw new Error("Empty base58 string");
  }
  if (input.length > 256 || /\s/.test(input)) {
    throw new Error("Base58 string exceeds 256-char limit or contains whitespace");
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

// ==================== PURE ED25519 CURVE CHECK & REAL PDA DERIVATION ====================
// Matches @solana/web3.js PublicKey.findProgramAddressSync / isOnCurve byte-for-byte
// without forcing heavy native Solana dependencies into EVM-only bundles.

const ED25519_P = (1n << 255n) - 19n;
const ED25519_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const ED25519_EXP_LEGENDRE = (ED25519_P - 1n) >> 1n;

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, mod: bigint): bigint {
  return modPow(a, mod - 2n, mod);
}

/**
 * Returns true if the 32-byte little-endian compressed point lies on the Ed25519 curve.
 * Solana PDAs MUST be off-curve (`!isOnEd25519Curve(bytes)`).
 */
export function isOnEd25519Curve(pubkeyBytes: Uint8Array | Buffer): boolean {
  if (pubkeyBytes.length !== 32) return false;
  let y = 0n;
  for (let i = 0; i < 32; i++) {
    const byte = i === 31 ? pubkeyBytes[i] & 0x7f : pubkeyBytes[i];
    y |= BigInt(byte) << BigInt(i * 8);
  }
  if (y >= ED25519_P) return false;
  const y2 = (y * y) % ED25519_P;
  const u = (y2 - 1n + ED25519_P) % ED25519_P;
  const v = (ED25519_D * y2 + 1n) % ED25519_P;
  const x2 = (u * modInv(v, ED25519_P)) % ED25519_P;
  if (x2 === 0n) {
    // Reject non-canonical negative zero sign bit (x == 0 with sign bit == 1)
    return (pubkeyBytes[31] & 0x80) === 0;
  }
  return modPow(x2, ED25519_EXP_LEGENDRE, ED25519_P) === 1n;
}

const PDA_MARKER = Buffer.from("ProgramDerivedAddress", "utf8");

function toSeedBuffer(seed: Uint8Array | Buffer | string): Buffer {
  if (typeof seed === "string") return Buffer.from(seed, "utf8");
  return Buffer.from(seed);
}

/**
 * Deterministic Solana PDA derivation identical to `@solana/web3.js` `PublicKey.findProgramAddressSync`.
 */
export function findProgramAddressSync(
  seeds: Array<Uint8Array | Buffer | string>,
  programId: string
): [string, number] {
  if (!isValidSolanaPubkey(programId)) {
    throw new Error(`Invalid Solana programId for PDA derivation: ${programId}`);
  }
  if (seeds.length > 16) {
    throw new Error(`Max PDA seed count exceeded (${seeds.length} > 16)`);
  }
  const programBytes = decodeBase58(programId);
  const seedBufs = seeds.map((s) => {
    const buf = toSeedBuffer(s);
    if (buf.length > 32) {
      throw new Error(`Max seed length exceeded (${buf.length} > 32 bytes)`);
    }
    return buf;
  });

  for (let bump = 255; bump >= 0; bump--) {
    const hash = crypto
      .createHash("sha256")
      .update(Buffer.concat([...seedBufs, Buffer.from([bump]), programBytes, PDA_MARKER]))
      .digest();
    if (!isOnEd25519Curve(hash)) {
      return [encodeBase58(hash), bump];
    }
  }
  throw new Error("Unable to find a viable program address nonce");
}

/**
 * Derives the canonical Associated Token Account (ATA) PDA for `(owner, mint, tokenProgramId)`.
 */
export function deriveAssociatedTokenAddress(
  owner: string,
  mint: string,
  tokenProgramId: string = SPL_TOKEN_PROGRAM_ID
): string {
  if (!isValidSolanaPubkey(owner)) throw new Error(`Invalid ATA owner pubkey: ${owner}`);
  if (!isValidSolanaPubkey(mint)) throw new Error(`Invalid ATA mint pubkey: ${mint}`);
  if (!isValidSolanaPubkey(tokenProgramId)) throw new Error(`Invalid tokenProgramId: ${tokenProgramId}`);
  const [ata] = findProgramAddressSync(
    [decodeBase58(owner), decodeBase58(tokenProgramId), decodeBase58(mint)],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return ata;
}

/**
 * Shared L1/L2 wallet guard rejecting invalid Base58 keys, default/zero pubkey,
 * and known executable Solana program IDs (including canonical FTDP splitter programs).
 * By default also requires the address to be an on-curve user wallet (not an off-curve PDA)
 * unless `opts.allowOffCurve` is true.
 */
export function isClaimableSolanaWallet(
  address: string,
  opts?: { extraProgramIds?: string[]; allowOffCurve?: boolean }
): boolean {
  if (!isValidSolanaPubkey(address)) return false;
  if (KNOWN_SOLANA_PROGRAM_IDS.has(address)) return false;
  if (opts?.extraProgramIds?.includes(address)) return false;
  if (!opts?.allowOffCurve) {
    return isOnEd25519Curve(decodeBase58(address));
  }
  return true;
}

/**
 * Validates that `addr` is a canonical Base58 32-byte Solana public key and returns its 32 raw bytes.
 */
function assertSolanaPubkeyBytes(addr: string, label: string): Buffer {
  if (!isValidSolanaPubkey(addr)) {
    throw new Error(`Invalid Solana ${label} public key: ${addr}`);
  }
  const bytes = decodeBase58(addr);
  if (bytes.length !== 32) {
    throw new Error(`Solana ${label} public key must decode to 32 bytes`);
  }
  return bytes;
}

function redactSolanaRpcUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const safePath = parsed.pathname.replace(
      /\/(api[-_]?key|apikey|key|token)\/[^/]+/gi,
      "/$1/[REDACTED]"
    );
    return `${parsed.origin}${safePath}`;
  } catch {
    return trimmed
      .split("?")[0]
      .split("#")[0]
      .replace(/\/(api[-_]?key|apikey|key|token)\/[^/]+/gi, "/$1/[REDACTED]");
  }
}

function redactUrlsInText(text: string): string {
  return String(text || "")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => redactSolanaRpcUrl(match))
    .replace(/(api[-_]?key|apikey|token)=([^\s&"'<>]+)/gi, "$1=[REDACTED]");
}

function assertSafeSolanaRpcUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Solana RPC URL: ${redactSolanaRpcUrl(trimmed)}`);
  }
  const isLocal =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
  const isProd =
    typeof process !== "undefined" &&
    Boolean(process.env) &&
    (process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT));
  const allowLocalHttp = !isProd;
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal && allowLocalHttp)) {
    throw new Error(
      `Unsafe Solana RPC protocol "${parsed.protocol}" for ${redactSolanaRpcUrl(trimmed)} (https required)`
    );
  }
  return trimmed;
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const declaredLen = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Solana RPC getAccountInfo response exceeded ${maxBytes} byte cap`);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Solana RPC getAccountInfo response exceeded ${maxBytes} byte cap`);
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * On-chain verification helper checking Solana RPC `getAccountInfo` to ensure
 * `address` is NOT an executable program account before sending payouts or claims.
 */
export async function assertClaimableSolanaWalletOnChain(
  rpcUrl: string,
  address: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<{ claimable: boolean; reason?: string }> {
  if (!isClaimableSolanaWallet(address, { allowOffCurve: true })) {
    return { claimable: false, reason: "Invalid Solana address or known executable program ID" };
  }
  const safeRpcUrl = assertSafeSolanaRpcUrl(rpcUrl);
  let res: Response;
  try {
    res = await fetchImpl(safeRpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [address, { encoding: "base64" }],
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? redactUrlsInText(err.message) : redactUrlsInText(String(err));
    throw new Error(`Solana RPC getAccountInfo request failed (${redactSolanaRpcUrl(safeRpcUrl)}): ${msg}`);
  }
  if (!res.ok) {
    throw new Error(`Solana RPC getAccountInfo failed with HTTP ${res.status}`);
  }
  const text = await readBoundedResponseText(res, 262_144);
  const payload = JSON.parse(text) as {
    result?: { value?: { executable?: boolean; owner?: string } | null };
    error?: { message?: string };
  };
  if (payload.error) {
    throw new Error(redactUrlsInText(payload.error.message || "Solana RPC error"));
  }
  if (payload.result?.value?.executable) {
    return { claimable: false, reason: "Account is an executable Solana program" };
  }
  return { claimable: true };
}

// ==================== ANCHOR INSTRUCTION ENCODERS & REAL INSTRUCTION BUILDERS ====================

export function anchorInstructionDiscriminator(instructionName: string): Buffer {
  return crypto.createHash("sha256").update(`global:${instructionName}`).digest().subarray(0, 8);
}

function encodeU64LE(value: bigint | number | string): Buffer {
  const n = BigInt(value);
  if (n < 0n || n > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`u64 out of range: ${value}`);
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(n, 0);
  return buf;
}

export interface SolanaAccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

/**
 * Serialized instruction matching `@solana/web3.js` `TransactionInstruction` structure.
 * Pass to `toWeb3TransactionInstruction(ix, web3)` to construct a live `web3.TransactionInstruction`.
 */
export interface SolanaTransactionInstruction {
  programId: string;
  keys: SolanaAccountMeta[];
  data: Buffer;
}

/**
 * Converts a `SolanaTransactionInstruction` into a `@solana/web3.js` `TransactionInstruction`.
 */
export function toWeb3TransactionInstruction<T = unknown>(
  ix: SolanaTransactionInstruction,
  web3: {
    PublicKey: new (value: string) => unknown;
    TransactionInstruction: new (args: {
      programId: unknown;
      keys: Array<{ pubkey: unknown; isSigner: boolean; isWritable: boolean }>;
      data: Buffer;
    }) => T;
  }
): T {
  return new web3.TransactionInstruction({
    programId: new web3.PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({
      pubkey: new web3.PublicKey(k.pubkey),
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    data: ix.data,
  });
}

export function deriveAdminUnionPdas(params: {
  programId?: string;
  splitterId?: string;
  creator?: string;
  splitterInfo?: string;
  user?: string;
}): {
  splitterInfo: string;
  splitterBump?: number;
  tokenStats: string;
  userInfo?: string;
  balanceInfo?: string;
} {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(programId, "programId");
  let splitterInfo = params.splitterInfo;
  let splitterBump: number | undefined;
  if (!splitterInfo) {
    if (!params.splitterId || !params.creator) {
      throw new Error("deriveAdminUnionPdas requires either `splitterInfo` or both `splitterId` and `creator`");
    }
    const creatorBytes = assertSolanaPubkeyBytes(params.creator, "creator");
    const [pda, bump] = findProgramAddressSync(
      [Buffer.from(params.splitterId, "utf8"), creatorBytes],
      programId
    );
    splitterInfo = pda;
    splitterBump = bump;
  }
  const splitterBytes = assertSolanaPubkeyBytes(splitterInfo, "splitterInfo");
  const [tokenStats] = findProgramAddressSync([splitterBytes, Buffer.from("SOL", "utf8")], programId);
  let userInfo: string | undefined;
  let balanceInfo: string | undefined;
  if (params.user) {
    const userBytes = assertSolanaPubkeyBytes(params.user, "user");
    [userInfo] = findProgramAddressSync([splitterBytes, userBytes], programId);
    [balanceInfo] = findProgramAddressSync([splitterBytes, userBytes, Buffer.from("SOL", "utf8")], programId);
  }
  return { splitterInfo, splitterBump, tokenStats, userInfo, balanceInfo };
}

export function deriveSplUnionPdas(params: {
  programId?: string;
  shareMint: string;
  userTokenAccount?: string;
}): {
  splitterInfo: string;
  splitterBump: number;
  tokenStats: string;
  extraAccountMetaList: string;
  balanceInfo?: string;
} {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.splUnion.programId;
  assertSolanaPubkeyBytes(programId, "programId");
  const mintBytes = assertSolanaPubkeyBytes(params.shareMint, "shareMint");
  const [splitterInfo, splitterBump] = findProgramAddressSync(
    [Buffer.from("splitter", "utf8"), mintBytes],
    programId
  );
  const splitterBytes = assertSolanaPubkeyBytes(splitterInfo, "splitterInfo");
  const [tokenStats] = findProgramAddressSync([splitterBytes, Buffer.from("SOL", "utf8")], programId);
  const [extraAccountMetaList] = findProgramAddressSync(
    [Buffer.from("extra-account-metas", "utf8"), mintBytes],
    programId
  );
  let balanceInfo: string | undefined;
  if (params.userTokenAccount) {
    const userAtaBytes = assertSolanaPubkeyBytes(params.userTokenAccount, "userTokenAccount");
    [balanceInfo] = findProgramAddressSync(
      [splitterBytes, userAtaBytes, Buffer.from("SOL", "utf8")],
      programId
    );
  }
  return { splitterInfo, splitterBump, tokenStats, extraAccountMetaList, balanceInfo };
}

export function buildAdminAddUserInstruction(params: {
  programId?: string;
  signer: string;
  splitterInfo: string;
  user: string;
  shares: bigint | number | string;
  vaultTokenAccount?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(params.signer, "signer");
  const userBytes = assertSolanaPubkeyBytes(params.user, "user");
  const pdas = deriveAdminUnionPdas({ programId, splitterInfo: params.splitterInfo, user: params.user });
  const keys: SolanaAccountMeta[] = [
    { pubkey: params.signer, isSigner: true, isWritable: true },
    { pubkey: params.splitterInfo, isSigner: false, isWritable: true },
    { pubkey: pdas.userInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.balanceInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.tokenStats, isSigner: false, isWritable: true },
    { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
  ];
  if (params.vaultTokenAccount) {
    assertSolanaPubkeyBytes(params.vaultTokenAccount, "vaultTokenAccount");
    keys.push({ pubkey: params.vaultTokenAccount, isSigner: false, isWritable: false });
  }
  const data = Buffer.concat([
    anchorInstructionDiscriminator("add_user"),
    userBytes,
    encodeU64LE(params.shares),
  ]);
  return { programId, keys, data };
}

export function buildAdminModifySharesInstruction(params: {
  programId?: string;
  signer: string;
  splitterInfo: string;
  shareholder: string;
  shares: bigint | number | string;
  vaultTokenAccount?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(params.signer, "signer");
  const holderBytes = assertSolanaPubkeyBytes(params.shareholder, "shareholder");
  const pdas = deriveAdminUnionPdas({ programId, splitterInfo: params.splitterInfo, user: params.shareholder });
  const keys: SolanaAccountMeta[] = [
    { pubkey: params.signer, isSigner: true, isWritable: false },
    { pubkey: params.splitterInfo, isSigner: false, isWritable: true },
    { pubkey: pdas.userInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.balanceInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.tokenStats, isSigner: false, isWritable: true },
  ];
  if (params.vaultTokenAccount) {
    assertSolanaPubkeyBytes(params.vaultTokenAccount, "vaultTokenAccount");
    keys.push({ pubkey: params.vaultTokenAccount, isSigner: false, isWritable: false });
  }
  const data = Buffer.concat([
    anchorInstructionDiscriminator("modify_shares"),
    holderBytes,
    encodeU64LE(params.shares),
  ]);
  return { programId, keys, data };
}

export function buildAdminReleaseUnallocatedInstruction(params: {
  programId?: string;
  signer: string;
  splitterInfo: string;
  vaultTokenAccount?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(params.signer, "signer");
  const pdas = deriveAdminUnionPdas({ programId, splitterInfo: params.splitterInfo });
  const keys: SolanaAccountMeta[] = [
    { pubkey: params.signer, isSigner: true, isWritable: false },
    { pubkey: params.splitterInfo, isSigner: false, isWritable: true },
    { pubkey: pdas.tokenStats, isSigner: false, isWritable: true },
  ];
  if (params.vaultTokenAccount) {
    assertSolanaPubkeyBytes(params.vaultTokenAccount, "vaultTokenAccount");
    keys.push({ pubkey: params.vaultTokenAccount, isSigner: false, isWritable: false });
  }
  return { programId, keys, data: anchorInstructionDiscriminator("release_unallocated") };
}

/**
 * Builds a `withdraw` instruction for `admin-union`.
 * NOTE: `admin-union` payout vaults target classic SPL Token (`SPL_TOKEN_PROGRAM_ID` /
 * `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) only; Token-2022 transfer-hook/fee
 * extension mints are not supported as admin-union payout vaults.
 */
export function buildAdminWithdrawInstruction(params: {
  programId?: string;
  user: string;
  splitterInfo: string;
  amount?: bigint | number | string;
  payoutMint?: string;
  splitterVaultAta?: string;
  userPayoutAta?: string;
  tokenProgramId?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(params.user, "user");
  const pdas = deriveAdminUnionPdas({ programId, splitterInfo: params.splitterInfo, user: params.user });
  const keys: SolanaAccountMeta[] = [
    { pubkey: params.user, isSigner: true, isWritable: false },
    { pubkey: params.user, isSigner: false, isWritable: true },
    { pubkey: params.splitterInfo, isSigner: false, isWritable: true },
    { pubkey: pdas.userInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.balanceInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.tokenStats, isSigner: false, isWritable: true },
  ];

  const tokenProgram = params.tokenProgramId || SPL_TOKEN_PROGRAM_ID;
  assertSolanaPubkeyBytes(tokenProgram, "tokenProgramId");
  if (tokenProgram === SPL_TOKEN_2022_PROGRAM_ID) {
    throw new Error(
      "admin-union payout vaults do not support Token-2022 (SPL_TOKEN_2022_PROGRAM_ID); use classic SPL_TOKEN_PROGRAM_ID"
    );
  }
  if (params.payoutMint) assertSolanaPubkeyBytes(params.payoutMint, "payoutMint");
  if (params.splitterVaultAta) assertSolanaPubkeyBytes(params.splitterVaultAta, "splitterVaultAta");
  if (params.userPayoutAta) assertSolanaPubkeyBytes(params.userPayoutAta, "userPayoutAta");
  const splitterAta =
    params.splitterVaultAta ||
    (params.payoutMint ? deriveAssociatedTokenAddress(params.splitterInfo, params.payoutMint, tokenProgram) : undefined);
  const userAta =
    params.userPayoutAta ||
    (params.payoutMint ? deriveAssociatedTokenAddress(params.user, params.payoutMint, tokenProgram) : undefined);
  if (splitterAta && userAta) {
    keys.push(
      { pubkey: splitterAta, isSigner: false, isWritable: true },
      { pubkey: userAta, isSigner: false, isWritable: true },
      { pubkey: tokenProgram, isSigner: false, isWritable: false }
    );
  }
  const data = Buffer.concat([anchorInstructionDiscriminator("withdraw"), encodeU64LE(params.amount ?? 0n)]);
  return { programId, keys, data };
}

export function buildSplRegisterInstruction(params: {
  programId?: string;
  payer: string;
  shareMint: string;
  shareTokenAccount: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.splUnion.programId;
  assertSolanaPubkeyBytes(params.payer, "payer");
  const shareAtaBytes = assertSolanaPubkeyBytes(params.shareTokenAccount, "shareTokenAccount");
  const pdas = deriveSplUnionPdas({
    programId,
    shareMint: params.shareMint,
    userTokenAccount: params.shareTokenAccount,
  });
  const keys: SolanaAccountMeta[] = [
    { pubkey: params.payer, isSigner: true, isWritable: true },
    { pubkey: pdas.splitterInfo, isSigner: false, isWritable: false },
    { pubkey: pdas.tokenStats, isSigner: false, isWritable: false },
    { pubkey: params.shareTokenAccount, isSigner: false, isWritable: false },
    { pubkey: pdas.balanceInfo!, isSigner: false, isWritable: true },
    { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
  ];
  const data = Buffer.concat([
    anchorInstructionDiscriminator("register"),
    shareAtaBytes,
  ]);
  return { programId, keys, data };
}

export function buildSplWithdrawInstruction(params: {
  programId?: string;
  user: string;
  shareMint: string;
  userShareTokenAccount: string;
  tokenIndex?: number;
  amount?: bigint | number | string;
  splitMint?: string;
  splitterVaultAta?: string;
  userSplitAta?: string;
  tokenProgramId?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.splUnion.programId;
  assertSolanaPubkeyBytes(params.user, "user");
  const pdas = deriveSplUnionPdas({
    programId,
    shareMint: params.shareMint,
    userTokenAccount: params.userShareTokenAccount,
  });
  const keys: SolanaAccountMeta[] = [
    { pubkey: params.user, isSigner: true, isWritable: false },
    { pubkey: params.user, isSigner: false, isWritable: true },
    { pubkey: params.shareMint, isSigner: false, isWritable: false },
    { pubkey: pdas.splitterInfo, isSigner: false, isWritable: true },
    { pubkey: params.userShareTokenAccount, isSigner: false, isWritable: false },
    { pubkey: pdas.balanceInfo!, isSigner: false, isWritable: true },
    { pubkey: pdas.tokenStats, isSigner: false, isWritable: true },
  ];

  const tokenProgram = params.tokenProgramId || SPL_TOKEN_PROGRAM_ID;
  assertSolanaPubkeyBytes(tokenProgram, "tokenProgramId");
  if (params.splitMint) assertSolanaPubkeyBytes(params.splitMint, "splitMint");
  if (params.splitterVaultAta) assertSolanaPubkeyBytes(params.splitterVaultAta, "splitterVaultAta");
  if (params.userSplitAta) assertSolanaPubkeyBytes(params.userSplitAta, "userSplitAta");
  const splitterAta =
    params.splitterVaultAta ||
    (params.splitMint ? deriveAssociatedTokenAddress(pdas.splitterInfo, params.splitMint, tokenProgram) : undefined);
  const userAta =
    params.userSplitAta ||
    (params.splitMint ? deriveAssociatedTokenAddress(params.user, params.splitMint, tokenProgram) : undefined);
  if (splitterAta && userAta) {
    keys.push(
      { pubkey: splitterAta, isSigner: false, isWritable: true },
      { pubkey: userAta, isSigner: false, isWritable: true },
      { pubkey: tokenProgram, isSigner: false, isWritable: false }
    );
  }
  const tokenIndex = params.tokenIndex ?? 0;
  if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex > 255) {
    throw new Error(`Invalid tokenIndex (must be uint8): ${tokenIndex}`);
  }
  const data = Buffer.concat([
    anchorInstructionDiscriminator("withdraw"),
    Buffer.from([tokenIndex]),
    encodeU64LE(params.amount ?? 0n),
  ]);
  return { programId, keys, data };
}

// ==================== HIGH-LEVEL SOLANA DATA UNION CLIENT ====================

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
 * Builds deterministic Anchor instruction plans AND real `@solana/web3.js`-compatible
 * `SolanaTransactionInstruction` payloads targeting live Mainnet/Devnet `admin-union`
 * (Anchor 0.30.1) and `spl-union` (Anchor 0.32.1) programs.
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
   * Derives live PDAs for this union binding (and optional user / share token account).
   */
  derivePdas(opts?: { user?: string; userShareTokenAccount?: string }) {
    if (this.binding.variant === "spl-transfer-hook") {
      if (!this.binding.shareMint) {
        throw new Error("Solana SPL union binding missing shareMint");
      }
      return deriveSplUnionPdas({
        programId: this.binding.programId,
        shareMint: this.binding.shareMint,
        userTokenAccount: opts?.userShareTokenAccount,
      });
    }
    return deriveAdminUnionPdas({
      programId: this.binding.programId,
      splitterInfo: this.binding.splitterPda,
      user: opts?.user,
    });
  }

  /**
   * Builds real `modify_shares` TransactionInstructions with derived PDAs for `admin-union`.
   */
  buildAdminModifySharesInstructions(
    ownerPubkey: string,
    updates: SolanaShareUpdate[],
    opts?: { vaultTokenAccount?: string }
  ): SolanaTransactionInstruction[] {
    if (this.binding.variant === "spl-transfer-hook") {
      throw new Error("buildAdminModifySharesInstructions is only valid for variant 'admin' unions");
    }
    if (!isValidSolanaPubkey(ownerPubkey)) {
      throw new Error(`Invalid Solana ownerPubkey: ${ownerPubkey}`);
    }
    const vaultAta =
      opts?.vaultTokenAccount ||
      (this.binding.payoutMint
        ? deriveAssociatedTokenAddress(this.binding.splitterPda, this.binding.payoutMint)
        : undefined);
    return updates.map((u) => {
      if (!isValidSolanaPubkey(u.shareholder)) {
        throw new Error(`Invalid Solana shareholder pubkey: ${u.shareholder}`);
      }
      return buildAdminModifySharesInstruction({
        programId: this.binding.programId,
        signer: ownerPubkey,
        splitterInfo: this.binding.splitterPda,
        shareholder: u.shareholder,
        shares: u.shares,
        vaultTokenAccount: vaultAta,
      });
    });
  }

  /**
   * Builds a real `withdraw` TransactionInstruction with derived PDAs and optional USDC/SPL ATAs.
   */
  buildWithdrawInstruction(params: {
    userPubkey: string;
    amount?: bigint | number | string;
    tokenIndex?: number;
    userShareTokenAccount?: string;
    splitterVaultAta?: string;
    userPayoutAta?: string;
    tokenProgramId?: string;
  }): SolanaTransactionInstruction {
    if (!isValidSolanaPubkey(params.userPubkey)) {
      throw new Error(`Invalid Solana userPubkey: ${params.userPubkey}`);
    }
    if (this.binding.variant === "spl-transfer-hook") {
      if (!this.binding.shareMint) {
        throw new Error("Solana SPL union binding missing shareMint");
      }
      const userShareAta =
        params.userShareTokenAccount ||
        deriveAssociatedTokenAddress(params.userPubkey, this.binding.shareMint, SPL_TOKEN_2022_PROGRAM_ID);
      const tokenIndex = params.tokenIndex ?? 0;
      const splitMint = this.binding.splitMints?.[tokenIndex] || this.binding.payoutMint;
      return buildSplWithdrawInstruction({
        programId: this.binding.programId,
        user: params.userPubkey,
        shareMint: this.binding.shareMint,
        userShareTokenAccount: userShareAta,
        tokenIndex,
        amount: params.amount ?? 0n,
        splitMint,
        splitterVaultAta: params.splitterVaultAta,
        userSplitAta: params.userPayoutAta,
        tokenProgramId: params.tokenProgramId,
      });
    }
    return buildAdminWithdrawInstruction({
      programId: this.binding.programId,
      user: params.userPubkey,
      splitterInfo: this.binding.splitterPda,
      amount: params.amount ?? 0n,
      payoutMint: this.binding.payoutMint,
      splitterVaultAta: params.splitterVaultAta,
      userPayoutAta: params.userPayoutAta,
      tokenProgramId: params.tokenProgramId,
    });
  }

  /**
   * Generates `modify_shares` instruction plans for `contracts-solana/admin-union`
   * directly from `ftdp-node` dual-chain metering output.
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
      const derived = deriveAdminUnionPdas({
        programId: this.binding.programId,
        splitterInfo: this.binding.splitterPda,
        user: u.shareholder,
      });
      const userInfoPda = accountOpts?.userInfoPdaByShareholder?.[u.shareholder] || derived.userInfo;
      const solBalanceInfoPda = accountOpts?.solBalanceInfoPda || derived.balanceInfo;
      const solTokenStatsPda = accountOpts?.solTokenStatsPda || derived.tokenStats;
      const accounts: Record<string, string> = {
        signer: ownerPubkey,
        splitterInfo: this.binding.splitterPda,
        ...(userInfoPda ? { userInfo: userInfoPda } : {}),
        ...(solBalanceInfoPda ? { solBalanceInfo: solBalanceInfoPda } : {}),
        ...(solTokenStatsPda ? { solTokenStats: solTokenStatsPda } : {}),
      };
      const defaultVaultAtas =
        this.binding.payoutMint && !accountOpts?.vaultTokenAccounts
          ? [deriveAssociatedTokenAddress(this.binding.splitterPda, this.binding.payoutMint)]
          : accountOpts?.vaultTokenAccounts;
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
        ...(defaultVaultAtas && defaultVaultAtas.length > 0 ? { remainingAccounts: defaultVaultAtas } : {}),
      };
    });
  }

  /**
   * Generates a `withdraw` instruction plan (amount = "0" withdraws all available allotment).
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
      const userShareAta =
        params.userTokenAccount ||
        deriveAssociatedTokenAddress(params.userPubkey, this.binding.shareMint, SPL_TOKEN_2022_PROGRAM_ID);
      const derived = deriveSplUnionPdas({
        programId: this.binding.programId,
        shareMint: this.binding.shareMint,
        userTokenAccount: userShareAta,
      });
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
          solBalanceInfo: params.solBalanceInfoPda || derived.balanceInfo!,
          solTokenStats: params.solTokenStatsPda || derived.tokenStats,
          userTokenAccount: userShareAta,
        },
        ...(splRemaining ? { remainingAccounts: splRemaining } : {}),
      };
    }

    const derived = deriveAdminUnionPdas({
      programId: this.binding.programId,
      splitterInfo: this.binding.splitterPda,
      user: params.userPubkey,
    });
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
        userInfo: params.userInfoPda || derived.userInfo!,
        solBalanceInfo: params.solBalanceInfoPda || derived.balanceInfo!,
        solTokenStats: params.solTokenStatsPda || derived.tokenStats,
        ...(params.userTokenAccount ? { userTokenAccount: params.userTokenAccount } : {}),
      },
      ...(splRemaining ? { remainingAccounts: splRemaining } : {}),
    };
  }
}

// ==================== SOLANA ON-CHAIN ACCESS GRANT COMPANION PDA ====================
// Matches `contracts-solana/admin-union/programs/multi-splitter-solana/src/state/access_grant.rs`
// byte-for-byte without touching any existing Mainnet account layout.

export const SOLANA_ACCESS_GRANT_SEED = "access_grant";
export const SOLANA_ACCESS_GRANT_SPACE = 114;

export const SOLANA_ACCESS_SCOPE = {
  READ: 1n << 0n,
  QUERY: 1n << 1n,
  STREAM: 1n << 2n,
  COMPUTE: 1n << 3n,
  DECRYPT_ENVELOPE: 1n << 4n,
  DELEGATE: 1n << 5n,
} as const;

export interface DecodedSolanaAccessGrant {
  splitter: string;
  buyer: string;
  scopeMask: bigint;
  grantedAt: number;
  expiresAt: number;
  paidUsdcBaseUnits: bigint;
  revoked: boolean;
  nonce: bigint;
  bump: number;
}

export function anchorAccountDiscriminator(accountName: string): Buffer {
  return crypto.createHash("sha256").update(`account:${accountName}`).digest().subarray(0, 8);
}

export function deriveAccessGrantPda(
  splitterInfo: string,
  buyer: string,
  programId: string = SOLANA_MAINNET_PROGRAMS.adminUnion.programId
): [string, number] {
  assertSolanaPubkeyBytes(programId, "programId");
  const splitterBytes = assertSolanaPubkeyBytes(splitterInfo, "splitterInfo");
  const buyerBytes = assertSolanaPubkeyBytes(buyer, "buyer");
  return findProgramAddressSync(
    [Buffer.from(SOLANA_ACCESS_GRANT_SEED, "utf8"), splitterBytes, buyerBytes],
    programId
  );
}

function encodeI64LE(value: bigint | number | string): Buffer {
  const n = BigInt(value);
  const min = -(1n << 63n);
  const max = (1n << 63n) - 1n;
  if (n < min || n > max) {
    throw new Error(`i64 out of range: ${value}`);
  }
  const buf = Buffer.alloc(8);
  buf.writeBigInt64LE(n, 0);
  return buf;
}

export function buildGrantAccessInstruction(params: {
  owner: string;
  splitterInfo: string;
  buyer: string;
  scopeMask: bigint | number | string;
  expiresAt: bigint | number | string;
  paidUsdcBaseUnits: bigint | number | string;
  programId?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(params.owner, "owner");
  assertSolanaPubkeyBytes(params.splitterInfo, "splitterInfo");
  const buyerBytes = assertSolanaPubkeyBytes(params.buyer, "buyer");
  const [accessGrantPda] = deriveAccessGrantPda(params.splitterInfo, params.buyer, programId);

  const data = Buffer.concat([
    anchorInstructionDiscriminator("grant_access"),
    buyerBytes,
    encodeU64LE(params.scopeMask),
    encodeI64LE(params.expiresAt),
    encodeU64LE(params.paidUsdcBaseUnits),
  ]);

  return {
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.splitterInfo, isSigner: false, isWritable: false },
      { pubkey: accessGrantPda, isSigner: false, isWritable: true },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  };
}

export function buildRevokeAccessInstruction(params: {
  signer: string;
  splitterInfo: string;
  buyer: string;
  programId?: string;
}): SolanaTransactionInstruction {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  assertSolanaPubkeyBytes(params.signer, "signer");
  assertSolanaPubkeyBytes(params.splitterInfo, "splitterInfo");
  const buyerBytes = assertSolanaPubkeyBytes(params.buyer, "buyer");
  const [accessGrantPda] = deriveAccessGrantPda(params.splitterInfo, params.buyer, programId);

  const data = Buffer.concat([anchorInstructionDiscriminator("revoke_access"), buyerBytes]);
  return {
    programId,
    keys: [
      { pubkey: params.signer, isSigner: true, isWritable: false },
      { pubkey: params.splitterInfo, isSigner: false, isWritable: false },
      { pubkey: accessGrantPda, isSigner: false, isWritable: true },
    ],
    data,
  };
}

export function decodeAccessGrantAccountData(rawData: Buffer | Uint8Array): DecodedSolanaAccessGrant {
  const buf = Buffer.from(rawData);
  if (buf.length < SOLANA_ACCESS_GRANT_SPACE) {
    throw new Error(`Invalid AccessGrant account length (${buf.length} < ${SOLANA_ACCESS_GRANT_SPACE})`);
  }
  const expectedDisc = anchorAccountDiscriminator("AccessGrant");
  if (!buf.subarray(0, 8).equals(expectedDisc)) {
    throw new Error("Invalid AccessGrant Anchor account discriminator");
  }
  let offset = 8;
  const splitter = encodeBase58(buf.subarray(offset, offset + 32));
  offset += 32;
  const buyer = encodeBase58(buf.subarray(offset, offset + 32));
  offset += 32;
  const scopeMask = buf.readBigUInt64LE(offset);
  offset += 8;
  const grantedAt = Number(buf.readBigInt64LE(offset));
  offset += 8;
  const expiresAt = Number(buf.readBigInt64LE(offset));
  offset += 8;
  const paidUsdcBaseUnits = buf.readBigUInt64LE(offset);
  offset += 8;
  const revokedByte = buf.readUInt8(offset);
  if (revokedByte !== 0 && revokedByte !== 1) {
    throw new Error(`Invalid AccessGrant Borsh boolean for revoked: ${revokedByte}`);
  }
  const revoked = revokedByte === 1;
  offset += 1;
  const nonce = buf.readBigUInt64LE(offset);
  offset += 8;
  const bump = buf.readUInt8(offset);

  return {
    splitter,
    buyer,
    scopeMask,
    grantedAt,
    expiresAt,
    paidUsdcBaseUnits,
    revoked,
    nonce,
    bump,
  };
}

export async function verifySolanaAccessGrantOnChain(params: {
  rpcUrl: string;
  splitterInfo: string;
  buyer: string;
  requiredScopeMask?: bigint;
  programId?: string;
  nowSec?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  active: boolean;
  status: "active" | "not_found" | "revoked" | "expired" | "insufficient_scope" | "invalid_account";
  pda: string;
  grant?: DecodedSolanaAccessGrant;
}> {
  const programId = params.programId || SOLANA_MAINNET_PROGRAMS.adminUnion.programId;
  const [pda] = deriveAccessGrantPda(params.splitterInfo, params.buyer, programId);
  const safeRpcUrl = assertSafeSolanaRpcUrl(params.rpcUrl);
  const doFetch = params.fetchImpl ?? globalThis.fetch;

  let res: Response;
  try {
    res = await doFetch(safeRpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [pda, { encoding: "base64" }],
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? redactUrlsInText(err.message) : redactUrlsInText(String(err));
    throw new Error(`Solana RPC getAccountInfo request failed (${redactSolanaRpcUrl(safeRpcUrl)}): ${msg}`);
  }
  if (!res.ok) {
    throw new Error(`Solana RPC getAccountInfo failed with HTTP ${res.status}`);
  }
  const text = await readBoundedResponseText(res, 262_144);
  const payload = JSON.parse(text) as {
    result?: { value?: { owner?: string; data?: [string, string] | string } | null };
    error?: { message?: string };
  };
  if (payload.error) {
    throw new Error(redactUrlsInText(payload.error.message || "Solana RPC error"));
  }
  const account = payload.result?.value;
  if (!account) {
    return { active: false, status: "not_found", pda };
  }
  if (account.owner !== programId) {
    return { active: false, status: "invalid_account", pda };
  }
  const b64 = Array.isArray(account.data) ? account.data[0] : account.data;
  if (typeof b64 !== "string") {
    return { active: false, status: "invalid_account", pda };
  }

  let grant: DecodedSolanaAccessGrant;
  try {
    grant = decodeAccessGrantAccountData(Buffer.from(b64, "base64"));
  } catch {
    return { active: false, status: "invalid_account", pda };
  }

  if (grant.splitter !== params.splitterInfo || grant.buyer !== params.buyer) {
    return { active: false, status: "invalid_account", pda, grant };
  }
  if (grant.revoked) {
    return { active: false, status: "revoked", pda, grant };
  }
  const nowSec = Math.floor(params.nowSec ?? Date.now() / 1000);
  if (nowSec >= grant.expiresAt) {
    return { active: false, status: "expired", pda, grant };
  }
  if (params.requiredScopeMask !== undefined && params.requiredScopeMask > 0n) {
    if ((grant.scopeMask & params.requiredScopeMask) !== params.requiredScopeMask) {
      return { active: false, status: "insufficient_scope", pda, grant };
    }
  }
  return { active: true, status: "active", pda, grant };
}
