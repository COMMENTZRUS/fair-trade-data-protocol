export const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>();
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP.set(BASE58_ALPHABET[i], i);
}

export const ARWEAVE_TX_ID_RE = /^[A-Za-z0-9_-]{43}$/;
export const SOLANA_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
export const HEX32_PREFIXED_RE = /^0x[0-9a-f]{64}$/i;
export const HEX32_RAW_RE = /^[0-9a-f]{64}$/i;
const MAX_BASE58_INPUT_LEN = 256;

export function isValidArweaveTxId(txId: string): boolean {
  return typeof txId === "string" && ARWEAVE_TX_ID_RE.test(txId);
}

export function isValidSolanaSignature(signature: string): boolean {
  if (typeof signature !== "string" || !SOLANA_SIG_RE.test(signature)) return false;
  try {
    return base58Decode(signature).length === 64;
  } catch {
    return false;
  }
}

export function isHex32(value: string, requirePrefix = true): boolean {
  if (typeof value !== "string") return false;
  return requirePrefix ? HEX32_PREFIXED_RE.test(value) : HEX32_RAW_RE.test(value);
}

export function base58Decode(input: string): Buffer {
  if (typeof input !== "string" || input.length === 0) throw new Error("Empty Base58 input");
  if (input.length > MAX_BASE58_INPUT_LEN) {
    throw new Error(`Base58 input exceeds max length (${MAX_BASE58_INPUT_LEN})`);
  }
  const s = input;
  let leadingZeros = 0;
  while (leadingZeros < s.length && s[leadingZeros] === "1") leadingZeros++;
  if (leadingZeros === s.length) return Buffer.alloc(leadingZeros, 0);
  const bytes: number[] = [];
  for (let i = leadingZeros; i < s.length; i++) {
    const val = BASE58_MAP.get(s[i]);
    if (val === undefined) throw new Error(`Invalid Base58 character "${s[i]}"`);
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = Buffer.alloc(leadingZeros + bytes.length, 0);
  for (let i = 0; i < bytes.length; i++) {
    out[leadingZeros + i] = bytes[bytes.length - 1 - i];
  }
  return out;
}

export function base58Encode(buf: Uint8Array): string {
  if (buf.length === 0) return "";
  let leadingZeros = 0;
  while (leadingZeros < buf.length && buf[leadingZeros] === 0) leadingZeros++;
  if (leadingZeros === buf.length) return "1".repeat(leadingZeros);
  const digits: number[] = [0];
  for (let i = leadingZeros; i < buf.length; i++) {
    let carry = buf[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let res = "1".repeat(leadingZeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    res += BASE58_ALPHABET[digits[i]];
  }
  return res;
}

export function encodeCompactU16(val: number): Buffer {
  if (!Number.isInteger(val) || val < 0 || val > 0xffff) {
    throw new Error(`compact-u16 value out of range (expected integer 0..65535, got ${val})`);
  }
  const out: number[] = [];
  let rem = val;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return Buffer.from(out);
}
