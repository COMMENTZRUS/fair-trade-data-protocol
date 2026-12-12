/**
 * Live On-Chain Solana Devnet End-to-End Test for FTDP USDC-Native Admin MultiSplitter
 *
 * Verifies real on-chain SPL USDC (6-decimal) transactions:
 *   1. Creates a 6-decimal Devnet mock USDC mint + splitter vault ATA + Alice/Bob/Carol USDC ATAs
 *   2. initialize(splitter_id, usdcMint)
 *   3. FTDP-M1: Pre-fund 20.00 USDC while total_shares == 0 -> parked in unallocated (Alice withdraws 0!)
 *   4. add_user(Alice, 600) & add_user(Bob, 400)
 *   5. FTDP-L2: Unauthorized third-party withdraw rejected on-chain
 *   6. release_unallocated() + deposit 30.00 USDC (total 50.00 USDC -> 30.00 Alice, 20.00 Bob)
 *   7. Late joiner Carol (1000 shares) added AFTER Stream 1 -> withdraws 0 USDC (zero retroactive dilution!)
 *   8. Alice & Bob self-sign withdraw(0) -> receive exact 30,000,000 & 20,000,000 micro-USDC
 *   9. Stream 2: deposit 40.00 USDC -> Alice (+12.00 = 42.00), Bob (+8.00 = 28.00), Carol (+20.00 = 20.00)
 *  10. Vault USDC balance == 0 (zero dust!)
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
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  createTransferInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";

const PROGRAM_ID = new PublicKey(
  process.env.FTDP_ADMIN_UNION_PROGRAM_ID || "5Dp7jJzYJnpUsTj8prsRdVMBbLj3wgBcvNzFMTW83taj"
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
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.SOLANA_DEVNET_KEYPAIR_JSON)));
  }
  const keyPath = process.env.SOLANA_KEYPAIR_PATH || `${process.env.HOME}/.config/solana/id.json`;
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendIxs(connection, payer, ixs, label, extraSigners = []) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await sleep(700);
      const tx = new Transaction().add(...ixs);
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
  assert.ok(startBal >= 100_000_000, "Need at least 0.10 Devnet SOL for rent/gas");

  const splitterId = `ftdp-usdc-${Date.now().toString(36)}`;
  const [splitterInfo] = PublicKey.findProgramAddressSync(
    [Buffer.from(splitterId), owner.publicKey.toBuffer()],
    PROGRAM_ID
  );
  const [solTokenStats] = PublicKey.findProgramAddressSync(
    [splitterInfo.toBuffer(), Buffer.from("SOL")],
    PROGRAM_ID
  );

  const usdcMintKp = Keypair.generate();
  const aliceKp = Keypair.generate();
  const bobKp = Keypair.generate();
  const carolKp = Keypair.generate();

  const ownerUsdcAta = getAssociatedTokenAddressSync(usdcMintKp.publicKey, owner.publicKey, false, TOKEN_PROGRAM_ID);
  const vaultUsdcAta = getAssociatedTokenAddressSync(usdcMintKp.publicKey, splitterInfo, true, TOKEN_PROGRAM_ID);
  const aliceUsdcAta = getAssociatedTokenAddressSync(usdcMintKp.publicKey, aliceKp.publicKey, false, TOKEN_PROGRAM_ID);
  const bobUsdcAta = getAssociatedTokenAddressSync(usdcMintKp.publicKey, bobKp.publicKey, false, TOKEN_PROGRAM_ID);
  const carolUsdcAta = getAssociatedTokenAddressSync(usdcMintKp.publicKey, carolKp.publicKey, false, TOKEN_PROGRAM_ID);

  const userPdas = (u) => ({
    userInfo: PublicKey.findProgramAddressSync([splitterInfo.toBuffer(), u.toBuffer()], PROGRAM_ID)[0],
    solBalanceInfo: PublicKey.findProgramAddressSync([splitterInfo.toBuffer(), u.toBuffer(), Buffer.from("SOL")], PROGRAM_ID)[0],
  });
  const alicePdas = userPdas(aliceKp.publicKey);
  const bobPdas = userPdas(bobKp.publicKey);
  const carolPdas = userPdas(carolKp.publicKey);

  // 1. Create 6-decimal Devnet mock USDC mint + ATAs + mint 100.00 USDC to owner
  const mintRent = await connection.getMinimumBalanceForRentExemption(82);
  await sendIxs(
    connection,
    owner,
    [
      SystemProgram.createAccount({
        fromPubkey: owner.publicKey,
        newAccountPubkey: usdcMintKp.publicKey,
        space: 82,
        lamports: mintRent,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMintInstruction(usdcMintKp.publicKey, 6, owner.publicKey, null, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner.publicKey, ownerUsdcAta, owner.publicKey, usdcMintKp.publicKey, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner.publicKey, vaultUsdcAta, splitterInfo, usdcMintKp.publicKey, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner.publicKey, aliceUsdcAta, aliceKp.publicKey, usdcMintKp.publicKey, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner.publicKey, bobUsdcAta, bobKp.publicKey, usdcMintKp.publicKey, TOKEN_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(owner.publicKey, carolUsdcAta, carolKp.publicKey, usdcMintKp.publicKey, TOKEN_PROGRAM_ID),
      createMintToInstruction(usdcMintKp.publicKey, ownerUsdcAta, owner.publicKey, 100_000_000, [], TOKEN_PROGRAM_ID),
    ],
    "create 6-dec Devnet USDC mint + vault/publisher ATAs",
    [usdcMintKp]
  );

  // 2. Initialize USDC Data Union Splitter PDA
  const initSig = await sendIxs(
    connection,
    owner,
    [
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: owner.publicKey, isSigner: true, isWritable: true },
          { pubkey: splitterInfo, isSigner: false, isWritable: true },
          { pubkey: solTokenStats, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("initialize"), encodeString(splitterId), usdcMintKp.publicKey.toBuffer()]),
      }),
    ],
    "initialize(USDC mint)"
  );

  // 3. FTDP-M1: Pre-fund 20.00 USDC while total_shares == 0 -> parked in unallocated
  const preFundSig = await sendIxs(
    connection,
    owner,
    [createTransferInstruction(ownerUsdcAta, vaultUsdcAta, owner.publicKey, 20_000_000, [], TOKEN_PROGRAM_ID)],
    "pre-fund 20.00 USDC @ 0 shares (FTDP-M1)"
  );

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
        { pubkey: vaultUsdcAta, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([anchorDisc("add_user"), userPubkey.toBuffer(), encodeU64(shares)]),
    });

  await sendIxs(connection, owner, [addUserIx(aliceKp.publicKey, alicePdas, 600)], "add_user(Alice, 600)");
  await sendIxs(connection, owner, [addUserIx(bobKp.publicKey, bobPdas, 400)], "add_user(Bob, 400)");

  const withdrawIx = (userPubkey, userAta, pdas, amount = 0, signerPubkey = userPubkey) =>
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: signerPubkey, isSigner: true, isWritable: false },
        { pubkey: userPubkey, isSigner: false, isWritable: true },
        { pubkey: splitterInfo, isSigner: false, isWritable: true },
        { pubkey: pdas.userInfo, isSigner: false, isWritable: true },
        { pubkey: pdas.solBalanceInfo, isSigner: false, isWritable: true },
        { pubkey: solTokenStats, isSigner: false, isWritable: true },
        { pubkey: vaultUsdcAta, isSigner: false, isWritable: true },
        { pubkey: userAta, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([anchorDisc("withdraw"), encodeU64(amount)]),
    });

  // 4. FTDP-L2: Unauthorized third-party withdraw rejected on-chain
  let unauthFailed = false;
  try {
    await sendIxs(connection, owner, [withdrawIx(aliceKp.publicKey, aliceUsdcAta, alicePdas, 0, owner.publicKey)], "unauth withdraw");
  } catch {
    unauthFailed = true;
  }
  assert.equal(unauthFailed, true, "FTDP-L2: third-party USDC withdraw must revert");
  console.log("  [OK] FTDP-L2 verified: third-party USDC withdraw rejected");

  // 5. FTDP-M1: Alice withdraws 0 before release_unallocated()
  await sendIxs(connection, owner, [withdrawIx(aliceKp.publicKey, aliceUsdcAta, alicePdas, 0)], "withdraw(Alice before release)", [aliceKp]);
  assert.equal(Number((await getAccount(connection, aliceUsdcAta)).amount), 0, "Alice must get 0 USDC before release");

  // 6. Owner releases unallocated 20.00 USDC + deposits 30.00 USDC (Stream 1 total = 50.00 USDC)
  const releaseSig = await sendIxs(
    connection,
    owner,
    [
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: owner.publicKey, isSigner: true, isWritable: false },
          { pubkey: splitterInfo, isSigner: false, isWritable: true },
          { pubkey: solTokenStats, isSigner: false, isWritable: true },
          { pubkey: vaultUsdcAta, isSigner: false, isWritable: false },
        ],
        data: anchorDisc("release_unallocated"),
      }),
    ],
    "release_unallocated (20.00 USDC)"
  );

  await sendIxs(
    connection,
    owner,
    [createTransferInstruction(ownerUsdcAta, vaultUsdcAta, owner.publicKey, 30_000_000, [], TOKEN_PROGRAM_ID)],
    "deposit Stream 1 (+30.00 USDC -> 50.00 USDC total)"
  );

  // 7. Add late joiner Carol (1000 shares) AFTER Stream 1 -> MUST receive 0 USDC from Stream 1
  await sendIxs(connection, owner, [addUserIx(carolKp.publicKey, carolPdas, 1000)], "add_user(Carol, 1000 late joiner)");
  await sendIxs(connection, owner, [withdrawIx(carolKp.publicKey, carolUsdcAta, carolPdas, 0)], "withdraw(Carol before stream 2)", [carolKp]);
  assert.equal(Number((await getAccount(connection, carolUsdcAta)).amount), 0, "Carol must receive 0 USDC from Stream 1");

  // 8. Alice & Bob claim Stream 1 -> exact 30.00 USDC and 20.00 USDC
  const aliceS1 = await sendIxs(connection, owner, [withdrawIx(aliceKp.publicKey, aliceUsdcAta, alicePdas, 0)], "withdraw(Alice 30.00 USDC)", [aliceKp]);
  const bobS1 = await sendIxs(connection, owner, [withdrawIx(bobKp.publicKey, bobUsdcAta, bobPdas, 0)], "withdraw(Bob 20.00 USDC)", [bobKp]);
  assert.equal(Number((await getAccount(connection, aliceUsdcAta)).amount), 30_000_000);
  assert.equal(Number((await getAccount(connection, bobUsdcAta)).amount), 20_000_000);

  // 9. Stream 2: deposit 40.00 USDC -> split across 2000 shares (Alice +12.00, Bob +8.00, Carol +20.00)
  await sendIxs(
    connection,
    owner,
    [createTransferInstruction(ownerUsdcAta, vaultUsdcAta, owner.publicKey, 40_000_000, [], TOKEN_PROGRAM_ID)],
    "deposit Stream 2 (40.00 USDC)"
  );
  await sendIxs(connection, owner, [withdrawIx(aliceKp.publicKey, aliceUsdcAta, alicePdas, 0)], "withdraw(Alice stream 2)", [aliceKp]);
  await sendIxs(connection, owner, [withdrawIx(bobKp.publicKey, bobUsdcAta, bobPdas, 0)], "withdraw(Bob stream 2)", [bobKp]);
  const carolS2 = await sendIxs(connection, owner, [withdrawIx(carolKp.publicKey, carolUsdcAta, carolPdas, 0)], "withdraw(Carol stream 2)", [carolKp]);

  const aFinal = Number((await getAccount(connection, aliceUsdcAta)).amount);
  const bFinal = Number((await getAccount(connection, bobUsdcAta)).amount);
  const cFinal = Number((await getAccount(connection, carolUsdcAta)).amount);
  const vaultFinal = Number((await getAccount(connection, vaultUsdcAta)).amount);

  console.log(`Final USDC balances -> Alice: ${aFinal / 1e6}, Bob: ${bFinal / 1e6}, Carol: ${cFinal / 1e6}, Vault Dust: ${vaultFinal}`);
  assert.equal(aFinal, 42_000_000, "Alice must total exact 42.00 USDC");
  assert.equal(bFinal, 28_000_000, "Bob must total exact 28.00 USDC");
  assert.equal(cFinal, 20_000_000, "Carol must total exact 20.00 USDC");
  assert.equal(vaultFinal, 0, "Zero USDC dust remaining in splitter vault");

  console.log("\n  PASS  Solana Devnet USDC Admin Union Live E2E: exact 42/28/20 USDC payouts, 0 retroactive dilution, 0 dust!");

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### Solana Devnet Native USDC Admin Union Live E2E — PASS",
        `- **Program ID**: \`${PROGRAM_ID.toBase58()}\``,
        `- **USDC Mint**: \`${usdcMintKp.publicKey.toBase58()}\``,
        `- **Splitter PDA**: \`${splitterInfo.toBase58()}\``,
        `- **Initialize Tx**: https://solscan.io/tx/${initSig}?cluster=devnet`,
        `- **FTDP-M1 Pre-Fund (20.00 USDC @ 0 shares) Tx**: https://solscan.io/tx/${preFundSig}?cluster=devnet`,
        `- **FTDP-M1 Release Unallocated Tx**: https://solscan.io/tx/${releaseSig}?cluster=devnet`,
        `- **Alice Stream 1 (30.00 USDC) Tx**: https://solscan.io/tx/${aliceS1}?cluster=devnet`,
        `- **Bob Stream 1 (20.00 USDC) Tx**: https://solscan.io/tx/${bobS1}?cluster=devnet`,
        `- **Carol Stream 2 (20.00 USDC; totals 42/28/20 USDC, 0 dust) Tx**: https://solscan.io/tx/${carolS2}?cluster=devnet`,
        "",
      ].join("\n")
    );
  }
}

main().catch((err) => {
  console.error("Solana Devnet USDC E2E failed:", err);
  process.exit(1);
});
