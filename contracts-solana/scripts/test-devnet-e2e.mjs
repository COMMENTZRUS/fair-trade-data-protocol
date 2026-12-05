/**
 * Live On-Chain Solana Devnet End-to-End Test for FTDP Standalone Admin MultiSplitter
 * Program ID: 4bPqi6X1iADz1WwqFXAZyevc543USjE47ujEfRjB43f7 (Solana Devnet, security-hardened u128 RPS)
 *
 * Verifies real on-chain transactions:
 *   1. initialize(splitter_id)
 *   2. add_user(Alice, 600) & add_user(Bob, 400)
 *   3. Deposit 0.05 SOL into splitter PDA
 *   4. Late joiner Carol added AFTER deposit (1000 shares) -> withdraw(0) yields 0 lamports (zero dilution!)
 *   5. Alice & Bob withdraw(0) -> exact 0.03 SOL (30,000,000 lamports) and 0.02 SOL (20,000,000 lamports)
 *   6. Second deposit 0.04 SOL -> Alice (+0.012 SOL), Bob (+0.008 SOL), Carol (+0.02 SOL)
 *   7. Rent-exempt reserve on splitter PDA remains intact
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

const PROGRAM_ID = new PublicKey(
  process.env.FTDP_ADMIN_UNION_PROGRAM_ID || "4bPqi6X1iADz1WwqFXAZyevc543USjE47ujEfRjB43f7"
);
const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";

function anchorDisc(name) {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function encodeString(str) {
  const bytes = Buffer.from(str, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
}

function encodeU64(n) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(n), 0);
  return buf;
}

function loadDeployer() {
  if (process.env.SOLANA_DEVNET_KEYPAIR_JSON) {
    const arr = JSON.parse(process.env.SOLANA_DEVNET_KEYPAIR_JSON);
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  const keyPath = process.env.SOLANA_KEYPAIR_PATH || `${process.env.HOME}/.config/solana/id.json`;
  const arr = JSON.parse(fs.readFileSync(keyPath, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(arr));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendIx(connection, payer, ix, label, extraSigners = []) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await sleep(700);
      const tx = new Transaction().add(ix);
      const sig = await sendAndConfirmTransaction(connection, tx, [payer, ...extraSigners], {
        commitment: "confirmed",
      });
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

async function main() {
  const connection = new Connection(RPC_URL, "confirmed");
  const owner = loadDeployer();

  const startBal = await connection.getBalance(owner.publicKey);
  console.log("Program ID:   ", PROGRAM_ID.toBase58());
  console.log("Owner Wallet: ", owner.publicKey.toBase58());
  console.log("Owner Balance:", (startBal / 1e9).toFixed(4), "SOL");
  assert.ok(startBal >= 150_000_000, "Need at least 0.15 Devnet SOL to run live E2E test");

  const splitterId = `ftdp-${Date.now().toString(36)}`;
  const [splitterInfo] = PublicKey.findProgramAddressSync(
    [Buffer.from(splitterId), owner.publicKey.toBuffer()],
    PROGRAM_ID
  );
  const [solTokenStats] = PublicKey.findProgramAddressSync(
    [splitterInfo.toBuffer(), Buffer.from("SOL")],
    PROGRAM_ID
  );

  const aliceKp = Keypair.generate();
  const bobKp = Keypair.generate();
  const carolKp = Keypair.generate();
  const alice = aliceKp.publicKey;
  const bob = bobKp.publicKey;
  const carol = carolKp.publicKey;

  const userPdas = (u) => {
    const [userInfo] = PublicKey.findProgramAddressSync(
      [splitterInfo.toBuffer(), u.toBuffer()],
      PROGRAM_ID
    );
    const [solBalanceInfo] = PublicKey.findProgramAddressSync(
      [splitterInfo.toBuffer(), u.toBuffer(), Buffer.from("SOL")],
      PROGRAM_ID
    );
    return { userInfo, solBalanceInfo };
  };

  const alicePdas = userPdas(alice);
  const bobPdas = userPdas(bob);
  const carolPdas = userPdas(carol);

  console.log("Splitter PDA: ", splitterInfo.toBase58());

  // 1. Initialize Data Union PDA
  const initSig = await sendIx(
    connection,
    owner,
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: owner.publicKey, isSigner: true, isWritable: true },
        { pubkey: splitterInfo, isSigner: false, isWritable: true },
        { pubkey: solTokenStats, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([anchorDisc("initialize"), encodeString(splitterId)]),
    }),
    "initialize"
  );

  const initialSplitterLamports = await connection.getBalance(splitterInfo);
  console.log("Initial rent-exempt reserve on splitter PDA:", initialSplitterLamports, "lamports");

  // 1b. FTDP-M1: Pre-fund 0.02 SOL while total_shares == 0 -> MUST park in unallocated, NOT 100% to Alice!
  const preFundSig = await sendIx(
    connection,
    owner,
    SystemProgram.transfer({
      fromPubkey: owner.publicKey,
      toPubkey: splitterInfo,
      lamports: 20_000_000,
    }),
    "pre-fund 0.02 SOL before any members (FTDP-M1)"
  );

  // 2. Add Alice (600 shares) and Bob (400 shares)
  const addUserIx = (userPubkey, pdas, shares) =>
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: owner.publicKey, isSigner: true, isWritable: true },
        { pubkey: splitterInfo, isSigner: false, isWritable: true },
        { pubkey: pdas.userInfo, isSigner: false, isWritable: true },
        { pubkey: pdas.solBalanceInfo, isSigner: false, isWritable: true },
        { pubkey: solTokenStats, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([anchorDisc("add_user"), userPubkey.toBuffer(), encodeU64(shares)]),
    });

  await sendIx(connection, owner, addUserIx(alice, alicePdas, 600), "add_user(Alice, 600)");
  await sendIx(connection, owner, addUserIx(bob, bobPdas, 400), "add_user(Bob, 400)");

  const withdrawIx = (userPubkey, pdas, amount = 0, signerPubkey = userPubkey) =>
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: signerPubkey, isSigner: true, isWritable: false },
        { pubkey: userPubkey, isSigner: false, isWritable: true },
        { pubkey: splitterInfo, isSigner: false, isWritable: true },
        { pubkey: pdas.userInfo, isSigner: false, isWritable: true },
        { pubkey: pdas.solBalanceInfo, isSigner: false, isWritable: true },
        { pubkey: solTokenStats, isSigner: false, isWritable: true },
      ],
      data: Buffer.concat([anchorDisc("withdraw"), encodeU64(amount)]),
    });

  // 2b. FTDP-L2: Third-party signer (owner) attempting to withdraw for Alice MUST fail with Unauthorized!
  let unauthorizedWithdrawFailed = false;
  try {
    await sendIx(connection, owner, withdrawIx(alice, alicePdas, 0, owner.publicKey), "unauthorized third-party withdraw");
  } catch {
    unauthorizedWithdrawFailed = true;
  }
  assert.equal(unauthorizedWithdrawFailed, true, "FTDP-L2: third-party withdraw must fail on-chain");
  console.log("  [OK] FTDP-L2 verified: third-party withdraw rejected on-chain");

  // 2c. FTDP-M1: Verify Alice cannot claim pre-funded 0.02 SOL before release_unallocated()
  await sendIx(connection, owner, withdrawIx(alice, alicePdas, 0), "withdraw(Alice before release_unallocated)", [aliceKp]);
  assert.equal(await connection.getBalance(alice), 0, "FTDP-M1: Alice must NOT capture pre-funded pool before release");

  // 2d. FTDP-M1: Owner calls release_unallocated() -> splits 0.02 SOL 60/40 (12M Alice, 8M Bob)
  const releaseIx = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: owner.publicKey, isSigner: true, isWritable: false },
      { pubkey: splitterInfo, isSigner: false, isWritable: true },
      { pubkey: solTokenStats, isSigner: false, isWritable: true },
    ],
    data: anchorDisc("release_unallocated"),
  });
  const releaseSig = await sendIx(connection, owner, releaseIx, "release_unallocated (FTDP-M1)");

  // 3. Deposit 0.03 SOL (30,000,000 lamports) -> combined Stream 1 = 0.05 SOL (30M Alice, 20M Bob)
  const deposit1Sig = await sendIx(
    connection,
    owner,
    SystemProgram.transfer({
      fromPubkey: owner.publicKey,
      toPubkey: splitterInfo,
      lamports: 30_000_000,
    }),
    "deposit_1 (0.03 SOL + 0.02 SOL released = 0.05 SOL)"
  );

  // 4. Add late-joiner Carol (1000 shares) AFTER deposit_1 -> MUST have 0 claimable from deposit_1
  await sendIx(connection, owner, addUserIx(carol, carolPdas, 1000), "add_user(Carol, 1000 late joiner)");

  // 5. Carol withdraws before deposit_2 -> 0 lamports (zero retroactive dilution!)
  await sendIx(connection, owner, withdrawIx(carol, carolPdas, 0), "withdraw(Carol before stream 2)", [carolKp]);
  assert.equal(await connection.getBalance(carol), 0, "Late joiner Carol must receive 0 from past deposit");

  // 6. Alice & Bob withdraw from deposit_1 -> exact 30,000,000 and 20,000,000 lamports!
  const aliceW1Sig = await sendIx(connection, owner, withdrawIx(alice, alicePdas, 0), "withdraw(Alice stream 1)", [aliceKp]);
  const bobW1Sig = await sendIx(connection, owner, withdrawIx(bob, bobPdas, 0), "withdraw(Bob stream 1)", [bobKp]);

  const aliceBal1 = await connection.getBalance(alice);
  const bobBal1 = await connection.getBalance(bob);
  console.log(`Stream 1 verified balances -> Alice: ${aliceBal1}, Bob: ${bobBal1}, Carol: 0`);
  assert.equal(aliceBal1, 30_000_000, "Alice must receive exact 60% of 0.05 SOL");
  assert.equal(bobBal1, 20_000_000, "Bob must receive exact 40% of 0.05 SOL");

  // 7. Second deposit 0.04 SOL (40,000,000 lamports) -> split across 2000 total shares (Alice 30%, Bob 20%, Carol 50%)
  await sendIx(
    connection,
    owner,
    SystemProgram.transfer({
      fromPubkey: owner.publicKey,
      toPubkey: splitterInfo,
      lamports: 40_000_000,
    }),
    "deposit_2 (0.04 SOL)"
  );

  await sendIx(connection, owner, withdrawIx(alice, alicePdas, 0), "withdraw(Alice stream 2)", [aliceKp]);
  await sendIx(connection, owner, withdrawIx(bob, bobPdas, 0), "withdraw(Bob stream 2)", [bobKp]);
  const carolW2Sig = await sendIx(connection, owner, withdrawIx(carol, carolPdas, 0), "withdraw(Carol stream 2)", [carolKp]);

  const aliceBal2 = await connection.getBalance(alice);
  const bobBal2 = await connection.getBalance(bob);
  const carolBal2 = await connection.getBalance(carol);
  const finalSplitterLamports = await connection.getBalance(splitterInfo);

  console.log(`Stream 2 verified totals -> Alice: ${aliceBal2}, Bob: ${bobBal2}, Carol: ${carolBal2}`);
  console.log(`Final splitter PDA lamports: ${finalSplitterLamports} (initial reserve: ${initialSplitterLamports})`);

  assert.equal(aliceBal2, 42_000_000, "Alice total must equal 30M + 12M = 42,000,000 lamports");
  assert.equal(bobBal2, 28_000_000, "Bob total must equal 20M + 8M = 28,000,000 lamports");
  assert.equal(carolBal2, 20_000_000, "Carol total must equal 0 + 20M = 20,000,000 lamports");
  assert.equal(finalSplitterLamports, initialSplitterLamports, "Zero dust left; rent-exempt reserve preserved exactly");

  console.log("\n  PASS  Solana Devnet Live E2E: exact u128 multi-stream payouts, 0 retroactive dilution, 0 dust!");

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### Solana Devnet Live On-Chain E2E Verification — PASS",
        `- **Program ID**: \`${PROGRAM_ID.toBase58()}\``,
        `- **Test Splitter PDA**: \`${splitterInfo.toBase58()}\``,
        `- **Initialize Tx**: https://solscan.io/tx/${initSig}?cluster=devnet`,
        `- **FTDP-M1 Pre-Fund (0.02 SOL @ 0 shares) Tx**: https://solscan.io/tx/${preFundSig}?cluster=devnet`,
        `- **FTDP-M1 Release Unallocated Tx**: https://solscan.io/tx/${releaseSig}?cluster=devnet`,
        `- **FTDP-L2 Unauthorized Third-Party Withdraw**: Blocked on-chain (Unauthorized)`,
        `- **Deposit 1 (0.03 SOL) Tx**: https://solscan.io/tx/${deposit1Sig}?cluster=devnet`,
        `- **Alice Claim (0.03 SOL) Tx**: https://solscan.io/tx/${aliceW1Sig}?cluster=devnet`,
        `- **Bob Claim (0.02 SOL) Tx**: https://solscan.io/tx/${bobW1Sig}?cluster=devnet`,
        `- **Carol Late-Joiner Claim (0.02 SOL from Stream 2 only) Tx**: https://solscan.io/tx/${carolW2Sig}?cluster=devnet`,
        `- **Accounting**: 0 lamports dust, exact rent-exempt reserve preserved (\`${finalSplitterLamports}\` lamports).`,
        "",
      ].join("\n")
    );
  }
}

main().catch((err) => {
  console.error("Solana Devnet E2E failed:", err);
  process.exit(1);
});
