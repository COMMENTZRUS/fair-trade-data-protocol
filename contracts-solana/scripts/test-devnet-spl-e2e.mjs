/**
 * Live On-Chain Solana Devnet End-to-End Test for FTDP Audited SPL Token-2022 Transfer-Hook MultiSplitter
 *
 * Verifies real on-chain Token-2022 transactions:
 *   1. FTDP-H4: Active mint_authority rejected on initialize(); revoking mint_authority allows initialize()
 *   2. FTDP-H4: Unauthorized caller rejected on initialize() (no squatting)
 *   3. FTDP-H4: Unregistered recipient transfer rejected (AccountNotRegistered, zero vault drain)
 *   4. FTDP-H4: register() syncs rps_at_last_share_change to current RPS (no backdated claims)
 *   5. FTDP-L3: Approved delegate executes delegated Token-2022 transfer successfully through transfer_hook
 *   6. FTDP-L2: Third-party withdraw rejected (Unauthorized); self-signed withdraw succeeds with exact payout
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  AuthorityType,
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  addExtraAccountMetasForExecute,
  createApproveCheckedInstruction,
  createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction,
  createInitializeTransferHookInstruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getExtraAccountMetaAddress,
  getMintLen,
} from "@solana/spl-token";

const PROGRAM_ID = new PublicKey(process.env.FTDP_SPL_UNION_PROGRAM_ID);
const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";

function anchorDisc(name) {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function encodeVecPubkey(pubkeys) {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(pubkeys.length, 0);
  return Buffer.concat([len, ...pubkeys.map((p) => p.toBuffer())]);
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

async function sendTx(connection, ixs, signers, label) {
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

async function expectFail(fn, label) {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  assert.equal(failed, true, `Expected failure: ${label}`);
  console.log(`  [OK] Expected revert verified: ${label}`);
}

async function main() {
  const connection = new Connection(RPC_URL, "confirmed");
  const payer = loadDeployer();
  const alice = Keypair.generate();
  const delegate = Keypair.generate();
  const mintKp = Keypair.generate();

  console.log("SPL Union Program ID:", PROGRAM_ID.toBase58());
  console.log("Payer Wallet:        ", payer.publicKey.toBase58());

  const [splitterInfo] = PublicKey.findProgramAddressSync(
    [Buffer.from("splitter"), mintKp.publicKey.toBuffer()],
    PROGRAM_ID
  );
  const [tokenStats] = PublicKey.findProgramAddressSync(
    [splitterInfo.toBuffer(), Buffer.from("SOL")],
    PROGRAM_ID
  );
  const extraMetas = getExtraAccountMetaAddress(mintKp.publicKey, PROGRAM_ID);

  const payerAta = getAssociatedTokenAddressSync(mintKp.publicKey, payer.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const aliceAta = getAssociatedTokenAddressSync(mintKp.publicKey, alice.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const balPda = (ata) =>
    PublicKey.findProgramAddressSync([splitterInfo.toBuffer(), ata.toBuffer(), Buffer.from("SOL")], PROGRAM_ID)[0];

  // 1. Create Token-2022 mint with TransferHook pointing to PROGRAM_ID + mint 100 shares to payerAta (mint authority STILL active)
  const mintLen = getMintLen([ExtensionType.TransferHook]);
  const mintRent = await connection.getMinimumBalanceForRentExemption(mintLen);
  await sendTx(
    connection,
    [
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mintKp.publicKey,
        space: mintLen,
        lamports: mintRent,
        programId: TOKEN_2022_PROGRAM_ID,
      }),
      createInitializeTransferHookInstruction(mintKp.publicKey, payer.publicKey, PROGRAM_ID, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(mintKp.publicKey, 0, payer.publicKey, null, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(payer.publicKey, payerAta, payer.publicKey, mintKp.publicKey, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(payer.publicKey, aliceAta, alice.publicKey, mintKp.publicKey, TOKEN_2022_PROGRAM_ID),
      createMintToInstruction(mintKp.publicKey, payerAta, payer.publicKey, 100, [], TOKEN_2022_PROGRAM_ID),
    ],
    [payer, mintKp],
    "create Token-2022 share mint + mint 100 shares"
  );

  const initIx = (signerPk, splitMints) =>
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: signerPk, isSigner: true, isWritable: true },
        { pubkey: mintKp.publicKey, isSigner: false, isWritable: false },
        { pubkey: splitterInfo, isSigner: false, isWritable: true },
        { pubkey: tokenStats, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([anchorDisc("initialize"), encodeVecPubkey(splitMints)]),
    });

  // 2. FTDP-H4: initialize MUST fail while mint_authority is still active
  await expectFail(
    () => sendTx(connection, [initIx(payer.publicKey, [PublicKey.default])], [payer], "init with active mint_authority"),
    "FTDP-H4 active mint_authority rejected"
  );

  // 3. Revoke mint_authority -> fixed supply of 100 shares
  await sendTx(
    connection,
    [createSetAuthorityInstruction(mintKp.publicKey, payer.publicKey, AuthorityType.MintTokens, null, [], TOKEN_2022_PROGRAM_ID)],
    [payer],
    "revoke mint_authority (fixed supply)"
  );

  // 4. FTDP-H4: unauthorized attacker (alice) cannot squat initialize()
  await expectFail(
    () => sendTx(connection, [initIx(alice.publicKey, [PublicKey.default])], [payer, alice], "unauthorized init"),
    "FTDP-H4 unauthorized initialize rejected"
  );

  // 5. Authorized TransferHook authority initializes splitter + extra-account-metas
  const initSig = await sendTx(
    connection,
    [initIx(payer.publicKey, [PublicKey.default])],
    [payer],
    "initialize([SOL])"
  );
  await sendTx(
    connection,
    [
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: extraMetas, isSigner: false, isWritable: true },
          { pubkey: mintKp.publicKey, isSigner: false, isWritable: false },
          { pubkey: splitterInfo, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: anchorDisc("initialize_extra_account_meta_list"),
      }),
    ],
    [payer],
    "initialize_extra_account_meta_list"
  );

  const registerIx = (ata) =>
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: splitterInfo, isSigner: false, isWritable: false },
        { pubkey: tokenStats, isSigner: false, isWritable: false },
        { pubkey: ata, isSigner: false, isWritable: false },
        { pubkey: balPda(ata), isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([anchorDisc("register"), ata.toBuffer()]),
    });

  // 6. Register genesis holder payerAta BEFORE revenue arrives
  await sendTx(connection, [registerIx(payerAta)], [payer], "register(payerAta genesis)");

  // 7. Deposit 0.02 SOL (20M lamports) into splitter PDA -> 100% belongs to payerAta
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 20_000_000 })],
    [payer],
    "deposit Stream 1 (0.02 SOL)"
  );

  // 8. FTDP-H4: Transferring to unregistered aliceAta MUST revert (AccountNotRegistered)
  const unregTransfer = createTransferCheckedInstruction(
    payerAta, mintKp.publicKey, aliceAta, payer.publicKey, 50, 0, [], TOKEN_2022_PROGRAM_ID
  );
  await addExtraAccountMetasForExecute(
    connection, unregTransfer, PROGRAM_ID, payerAta, mintKp.publicKey, aliceAta, payer.publicKey, 50, "confirmed"
  );
  await expectFail(
    () => sendTx(connection, [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), unregTransfer], [payer], "unreg transfer"),
    "FTDP-H4 unregistered recipient transfer rejected"
  );

  // 9. Register zero-balance aliceAta -> starts at current RPS (no backdated claims!)
  await sendTx(connection, [registerIx(aliceAta)], [payer], "register(aliceAta zero-balance)");

  // 10. FTDP-L3: Approve delegate on payerAta and execute delegated transfer of 50 shares -> aliceAta
  await sendTx(
    connection,
    [createApproveCheckedInstruction(payerAta, mintKp.publicKey, delegate.publicKey, payer.publicKey, 50, 0, [], TOKEN_2022_PROGRAM_ID)],
    [payer],
    "approve delegate (50 shares)"
  );
  const delTransfer = createTransferCheckedInstruction(
    payerAta, mintKp.publicKey, aliceAta, delegate.publicKey, 50, 0, [], TOKEN_2022_PROGRAM_ID
  );
  await addExtraAccountMetasForExecute(
    connection, delTransfer, PROGRAM_ID, payerAta, mintKp.publicKey, aliceAta, delegate.publicKey, 50, "confirmed"
  );
  const delSig = await sendTx(
    connection,
    [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), delTransfer],
    [payer, delegate],
    "FTDP-L3 delegated transfer (50 shares payer -> alice)"
  );
  const aliceAcct = await getAccount(connection, aliceAta, "confirmed", TOKEN_2022_PROGRAM_ID);
  assert.equal(Number(aliceAcct.amount), 50, "Alice must hold 50 shares after delegated transfer");

  // 11. Deposit Stream 2 (0.02 SOL) -> split 50/50 (10M payer, 10M alice); Alice MUST NOT get Stream 1!
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 20_000_000 })],
    [payer],
    "deposit Stream 2 (0.02 SOL)"
  );

  const withdrawIx = (signerPk, userPk, ata, tokenIdx = 0, amount = 0) =>
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: signerPk, isSigner: true, isWritable: false },
        { pubkey: userPk, isSigner: false, isWritable: true },
        { pubkey: mintKp.publicKey, isSigner: false, isWritable: false },
        { pubkey: splitterInfo, isSigner: false, isWritable: true },
        { pubkey: ata, isSigner: false, isWritable: false },
        { pubkey: balPda(ata), isSigner: false, isWritable: true },
        { pubkey: tokenStats, isSigner: false, isWritable: true },
      ],
      data: Buffer.concat([anchorDisc("withdraw"), Buffer.from([tokenIdx]), encodeU64(amount)]),
    });

  // 12. FTDP-L2: Third-party (payer) attempting to force-withdraw for Alice MUST fail
  await expectFail(
    () => sendTx(connection, [withdrawIx(payer.publicKey, alice.publicKey, aliceAta)], [payer], "third-party withdraw"),
    "FTDP-L2 third-party withdraw rejected"
  );

  // 13. Alice self-signs withdraw(0, 0) -> receives EXACTLY 10,000,000 lamports (50% of Stream 2 only, 0 from Stream 1!)
  const aliceWSig = await sendTx(
    connection,
    [withdrawIx(alice.publicKey, alice.publicKey, aliceAta)],
    [payer, alice],
    "FTDP-L2 Alice self-signed withdraw"
  );
  const aliceBal = await connection.getBalance(alice.publicKey);
  console.log(`Alice verified balance: ${aliceBal} lamports (expected 10,000,000)`);
  assert.equal(aliceBal, 10_000_000, "Alice must receive exactly 10M lamports (no backdated claim from Stream 1)");

  console.log("\n  PASS  Solana Devnet SPL Token-2022 Live E2E: H4 + L2 + L3 verified on-chain!");

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### Solana Devnet SPL Token-2022 Transfer-Hook Live E2E — PASS",
        `- **Program ID**: \`${PROGRAM_ID.toBase58()}\``,
        `- **Initialize Tx (Fixed Supply + Hook Authority)**: https://solscan.io/tx/${initSig}?cluster=devnet`,
        `- **FTDP-L3 Delegated Transfer Tx**: https://solscan.io/tx/${delSig}?cluster=devnet`,
        `- **FTDP-L2 Alice Self-Signed Claim (exact 10M lamports, 0 backdated) Tx**: https://solscan.io/tx/${aliceWSig}?cluster=devnet`,
        "",
      ].join("\n")
    );
  }
}

main().catch((err) => {
  console.error("Solana Devnet SPL E2E failed:", err);
  process.exit(1);
});
