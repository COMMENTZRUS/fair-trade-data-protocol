import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";

export const CANONICAL_DEVNET_ADMIN_PROGRAM_ID = "22fCzmUfZDyEK8rYvAUsvAwdxgbreooZsnUfYLBU4hfh";
export const CANONICAL_DEVNET_SPL_PROGRAM_ID = "9xy7QDAj6mb7HNJScUhuFFGiiy5sEkiLXapXsX4bn3ue";
export const DEFAULT_DEVNET_RPC_URL = "https://api.devnet.solana.com";

export function resolveProgramId(envVarName, fallbackId) {
  const raw = (process.env[envVarName] || fallbackId || "").trim();
  if (!raw) {
    throw new Error(`Missing required Solana program ID (${envVarName})`);
  }
  try {
    return new PublicKey(raw);
  } catch (err) {
    throw new Error(`Invalid Solana program ID for ${envVarName} ("${raw}"): ${err?.message || err}`);
  }
}

export function anchorDisc(name) {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

export function encodeString(str) {
  const bytes = Buffer.from(str, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
}

export function encodeVecPubkey(pubkeys) {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(pubkeys.length, 0);
  return Buffer.concat([len, ...pubkeys.map((p) => p.toBuffer())]);
}

export function encodeU64(n) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(n), 0);
  return buf;
}

export function loadDeployer() {
  if (process.env.SOLANA_DEVNET_KEYPAIR_JSON) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.SOLANA_DEVNET_KEYPAIR_JSON)));
  }
  const keyPath = process.env.SOLANA_KEYPAIR_PATH || `${process.env.HOME}/.config/solana/id.json`;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sendTx(connection, ixs, signers, label) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await sleep(700);
      const tx = new Transaction().add(...ixs);
      const sig = await sendAndConfirmTransaction(connection, tx, signers, { commitment: "confirmed" });
      console.log(`  [TX] ${label}: https://solscan.io/tx/${sig}?cluster=devnet`);
      return sig;
    } catch (err) {
      if (String(err).includes("429") && attempt < 4) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

export async function expectFail(fn, label) {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  assert.equal(failed, true, `Expected failure: ${label}`);
  console.log(`  [OK] Expected revert verified: ${label}`);
}
