/**
 * Live On-Chain Solana Devnet End-to-End Test for FTDP Audited SPL Token-2022 Transfer-Hook MultiSplitter
 *
 * Verifies real on-chain Token-2022 transactions:
 *   1. FTDP-H4: Active mint_authority rejected on initialize(); revoking mint_authority allows initialize()
 *   2. FTDP-H4: Unauthorized caller rejected on initialize() (no squatting)
 *   3. FTDP-H4 (1-Lamport Griefing Fix): Attacker sends 1 lamport + Stream 1 arrives BEFORE genesis holder Bob
 *      registers; Bob (holding 40 genesis shares) MUST STILL be able to register at checkpoint 0 and claim his
 *      exact 40% share (never frozen by 1-lamport griefing!).
 *   4. FTDP-H4: Unregistered zero-balance recipient transfer rejected (AccountNotRegistered, zero vault drain)
 *   5. FTDP-H4: Zero-balance register() syncs rps_at_last_share_change to current RPS (no backdated claims)
 *   6. FTDP-L3: Approved delegate executes delegated Token-2022 transfer successfully through transfer_hook
 *   7. FTDP-L2: Third-party withdraw rejected (Unauthorized); self-signed withdraw succeeds with exact payout
 *   8. Burn Reconciliation: Bob claims then burns all 40 shares via Token-2022 BurnChecked (mint.supply 100 -> 60);
 *      Stream 3 (60M lamports) splits 50/50 (30M Alice, 30M Payer) with ZERO stuck rewards; then Payer transfers
 *      15 shares back to Bob and Stream 4 (60M lamports) pays Bob his exact 15M (no stale withdrawn offset).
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
  createBurnCheckedInstruction,
  createInitializeMintInstruction,
  createInitializeTransferHookInstruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getExtraAccountMetaAddress,
  getMint,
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
  const bob = Keypair.generate(); // Genesis holder (40 shares) who registers LATE after 1-lamport griefing
  const alice = Keypair.generate(); // New holder (0 shares at genesis)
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
  const bobAta = getAssociatedTokenAddressSync(mintKp.publicKey, bob.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const aliceAta = getAssociatedTokenAddressSync(mintKp.publicKey, alice.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const balPda = (ata) =>
    PublicKey.findProgramAddressSync([splitterInfo.toBuffer(), ata.toBuffer(), Buffer.from("SOL")], PROGRAM_ID)[0];

  // 1. Create Token-2022 mint with TransferHook pointing to PROGRAM_ID + mint 60 to payer, 40 to bob (100 total)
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
      createAssociatedTokenAccountInstruction(payer.publicKey, bobAta, bob.publicKey, mintKp.publicKey, TOKEN_2022_PROGRAM_ID),
      createAssociatedTokenAccountInstruction(payer.publicKey, aliceAta, alice.publicKey, mintKp.publicKey, TOKEN_2022_PROGRAM_ID),
      createMintToInstruction(mintKp.publicKey, payerAta, payer.publicKey, 60, [], TOKEN_2022_PROGRAM_ID),
      createMintToInstruction(mintKp.publicKey, bobAta, payer.publicKey, 40, [], TOKEN_2022_PROGRAM_ID),
    ],
    [payer, mintKp],
    "create Token-2022 share mint + mint genesis shares (60 payer, 40 bob)"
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

  // 3. Revoke mint_authority -> fixed genesis supply of 100 shares
  await sendTx(
    connection,
    [createSetAuthorityInstruction(mintKp.publicKey, payer.publicKey, AuthorityType.MintTokens, null, [], TOKEN_2022_PROGRAM_ID)],
    [payer],
    "revoke mint_authority (fixed supply = 100)"
  );

  // 4. FTDP-H4: unauthorized attacker (alice) cannot squat initialize()
  await expectFail(
    () => sendTx(connection, [initIx(alice.publicKey, [PublicKey.default])], [payer, alice], "unauthorized init"),
    "FTDP-H4 unauthorized initialize rejected"
  );

  // 4b. FTDP-H4: empty or duplicate split_mints rejected on initialize()
  await expectFail(
    () => sendTx(connection, [initIx(payer.publicKey, [PublicKey.default, PublicKey.default])], [payer], "duplicate split_mints"),
    "FTDP-H4 duplicate split_mints rejected"
  );

  // 4c. FTDP-H4: zero-supply mint (even with revoked mint_authority) MUST be rejected on initialize()
  const zeroMintKp = Keypair.generate();
  const [zeroSplitter] = PublicKey.findProgramAddressSync([Buffer.from("splitter"), zeroMintKp.publicKey.toBuffer()], PROGRAM_ID);
  const [zeroStats] = PublicKey.findProgramAddressSync([zeroSplitter.toBuffer(), Buffer.from("SOL")], PROGRAM_ID);
  await sendTx(
    connection,
    [
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: zeroMintKp.publicKey,
        space: mintLen,
        lamports: mintRent,
        programId: TOKEN_2022_PROGRAM_ID,
      }),
      createInitializeTransferHookInstruction(zeroMintKp.publicKey, payer.publicKey, PROGRAM_ID, TOKEN_2022_PROGRAM_ID),
      createInitializeMintInstruction(zeroMintKp.publicKey, 0, payer.publicKey, null, TOKEN_2022_PROGRAM_ID),
      createSetAuthorityInstruction(zeroMintKp.publicKey, payer.publicKey, AuthorityType.MintTokens, null, [], TOKEN_2022_PROGRAM_ID),
    ],
    [payer, zeroMintKp],
    "create zero-supply Token-2022 mint with revoked mint_authority"
  );
  await expectFail(
    () =>
      sendTx(
        connection,
        [
          new TransactionInstruction({
            programId: PROGRAM_ID,
            keys: [
              { pubkey: payer.publicKey, isSigner: true, isWritable: true },
              { pubkey: zeroMintKp.publicKey, isSigner: false, isWritable: false },
              { pubkey: zeroSplitter, isSigner: false, isWritable: true },
              { pubkey: zeroStats, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: Buffer.concat([anchorDisc("initialize"), encodeVecPubkey([PublicKey.default])]),
          }),
        ],
        [payer],
        "init with zero-supply mint"
      ),
    "FTDP-H4 zero-supply mint rejected"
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

  // 6. 1-LAMPORT GRIEFING ATTACK REPRODUCTION:
  //    Attacker sends 1 lamport IMMEDIATELY after initialize() BEFORE ANY genesis holder registers!
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 1 })],
    [payer],
    "GRIEFING ATTACK: send 1 lamport immediately after initialize()"
  );

  //    Payer (60 genesis shares) MUST still be able to register after the 1-lamport griefing dust!
  await sendTx(connection, [registerIx(payerAta)], [payer], "register(payerAta 60 genesis shares AFTER 1-lamport attack)");

  // 7. Deposit Stream 1 (19,999,999 lamports -> 20,000,000 total with the 1 lamport)
  //    AND Payer withdraws his 60% (12,000,000) so last_recorded_rps > 0 BEFORE Bob registers!
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 19_999_999 })],
    [payer],
    "deposit Stream 1 (total 20,000,000 lamports)"
  );
  await sendTx(
    connection,
    [withdrawIx(payer.publicKey, payer.publicKey, payerAta)],
    [payer],
    "payer withdraws Stream 1 share (12M, advances last_recorded_rps > 0)"
  );

  // 8. Bob (40 genesis shares) registers LATE after revenue arrived AND last_recorded_rps > 0!
  //    MUST SUCCEED at checkpoint 0 and allow Bob to claim his exact 40% (8,000,000 lamports)!
  const lateRegSig = await sendTx(
    connection,
    [registerIx(bobAta)],
    [payer],
    "LATE register(bobAta 40 genesis shares after Stream 1 & RPS > 0)"
  );
  await sendTx(
    connection,
    [withdrawIx(bob.publicKey, bob.publicKey, bobAta)],
    [payer, bob],
    "Bob withdraws Stream 1 share after late registration"
  );
  const bobAfterStream1 = await connection.getBalance(bob.publicKey);
  console.log(`Bob balance after late genesis registration + Stream 1: ${bobAfterStream1} (expected 8,000,000)`);
  assert.equal(bobAfterStream1, 8_000_000, "Late-registering genesis holder Bob must receive exact 40% (8M lamports)");

  // 9. FTDP-H4: Transferring to unregistered zero-balance aliceAta MUST revert (AccountNotRegistered)
  const unregTransfer = createTransferCheckedInstruction(
    payerAta, mintKp.publicKey, aliceAta, payer.publicKey, 30, 0, [], TOKEN_2022_PROGRAM_ID
  );
  await addExtraAccountMetasForExecute(
    connection, unregTransfer, PROGRAM_ID, payerAta, mintKp.publicKey, aliceAta, payer.publicKey, 30, "confirmed"
  );
  await expectFail(
    () => sendTx(connection, [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), unregTransfer], [payer], "unreg transfer"),
    "FTDP-H4 unregistered recipient transfer rejected"
  );

  // 10. Register zero-balance aliceAta -> starts at current RPS (zero backdated claims from Stream 1!)
  //     AND assert splitter vault does NOT pay user BalanceInfo rent (payer pays rent, vault lamports unchanged!)
  const vaultBeforeReg = await connection.getBalance(splitterInfo);
  await sendTx(connection, [registerIx(aliceAta)], [payer], "register(aliceAta zero-balance)");
  const vaultAfterReg = await connection.getBalance(splitterInfo);
  assert.equal(vaultAfterReg, vaultBeforeReg, "FTDP-H4: splitter vault must NOT pay rent for user BalanceInfo");
  console.log(`  [OK] FTDP-H4 vault rent invariant verified: splitterInfo stayed ${vaultAfterReg} lamports`);

  // 11. FTDP-L3: Approve delegate on payerAta and execute delegated transfer of 30 shares -> aliceAta
  await sendTx(
    connection,
    [createApproveCheckedInstruction(payerAta, mintKp.publicKey, delegate.publicKey, payer.publicKey, 30, 0, [], TOKEN_2022_PROGRAM_ID)],
    [payer],
    "approve delegate (30 shares)"
  );
  const delTransfer = createTransferCheckedInstruction(
    payerAta, mintKp.publicKey, aliceAta, delegate.publicKey, 30, 0, [], TOKEN_2022_PROGRAM_ID
  );
  await addExtraAccountMetasForExecute(
    connection, delTransfer, PROGRAM_ID, payerAta, mintKp.publicKey, aliceAta, delegate.publicKey, 30, "confirmed"
  );
  const delSig = await sendTx(
    connection,
    [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), delTransfer],
    [payer, delegate],
    "FTDP-L3 delegated transfer (30 shares payer -> alice)"
  );
  const aliceAcct = await getAccount(connection, aliceAta, "confirmed", TOKEN_2022_PROGRAM_ID);
  assert.equal(Number(aliceAcct.amount), 30, "Alice must hold 30 shares after delegated transfer");

  // 12. Deposit Stream 2 (20,000,000 lamports) -> Payer 30% (6M), Alice 30% (6M), Bob 40% (8M)
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 20_000_000 })],
    [payer],
    "deposit Stream 2 (20,000,000 lamports)"
  );

  // 13. FTDP-L2: Third-party (payer) attempting to force-withdraw for Alice MUST fail
  await expectFail(
    () => sendTx(connection, [withdrawIx(payer.publicKey, alice.publicKey, aliceAta)], [payer], "third-party withdraw"),
    "FTDP-L2 third-party withdraw rejected"
  );

  // 14. Alice & Bob self-sign withdraw(0, 0) for Stream 2
  const aliceWSig = await sendTx(
    connection,
    [withdrawIx(alice.publicKey, alice.publicKey, aliceAta)],
    [payer, alice],
    "FTDP-L2 Alice self-signed withdraw (Stream 2)"
  );
  const aliceBalStream2 = await connection.getBalance(alice.publicKey);
  console.log(`Alice verified balance after Stream 2: ${aliceBalStream2} (expected 6,000,000)`);
  assert.equal(aliceBalStream2, 6_000_000, "Alice must receive exact 6M lamports (30% of Stream 2, 0 from Stream 1)");

  await sendTx(
    connection,
    [withdrawIx(bob.publicKey, bob.publicKey, bobAta)],
    [payer, bob],
    "Bob self-signed withdraw (Stream 2 -> total 16M)"
  );
  const bobAfterStream2 = await connection.getBalance(bob.publicKey);
  assert.equal(bobAfterStream2, 16_000_000, "Bob must hold exact 16M lamports (8M Stream 1 + 8M Stream 2)");

  // 15. TOKEN-2022 BURN RECONCILIATION TEST:
  //     Bob burns ALL 40 of his tokens via native Token-2022 BurnChecked (transfer_hook does NOT fire!).
  //     Live mint.supply drops from 100 -> 60 (30 Payer + 30 Alice).
  const burnSig = await sendTx(
    connection,
    [createBurnCheckedInstruction(bobAta, mintKp.publicKey, bob.publicKey, 40, 0, [], TOKEN_2022_PROGRAM_ID)],
    [payer, bob],
    "Token-2022 BurnChecked: Bob burns all 40 shares (mint.supply 100 -> 60)"
  );
  const mintAfterBurn = await getMint(connection, mintKp.publicKey, "confirmed", TOKEN_2022_PROGRAM_ID);
  assert.equal(Number(mintAfterBurn.supply), 60, "Live mint.supply must be 60 after burn");

  // 16. Deposit Stream 3 (60,000,000 lamports) AFTER Bob's burn!
  //     With live mint.supply reconciliation, Alice (30/60 = 50%) MUST receive 30,000,000 (NOT 18,000,000)!
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 60_000_000 })],
    [payer],
    "deposit Stream 3 (60,000,000 lamports post-burn)"
  );
  await sendTx(
    connection,
    [withdrawIx(alice.publicKey, alice.publicKey, aliceAta)],
    [payer, alice],
    "Alice withdraws post-burn Stream 3 share (expected +30M -> 36M total)"
  );
  const aliceAfterBurn = await connection.getBalance(alice.publicKey);
  console.log(`Alice balance after post-burn Stream 3: ${aliceAfterBurn} (expected 36,000,000)`);
  assert.equal(aliceAfterBurn, 36_000_000, "Alice must receive 50% (30M) of post-burn Stream 3 (0 stuck rewards!)");

  // 17. Re-entry after burn: Payer transfers 15 shares to Bob (who previously claimed 16M & burned to 0).
  //     Deposit Stream 4 (60,000,000 lamports) -> Bob (15/60 = 25%) MUST receive exact +15,000,000 (total 31M)!
  const reenterTransfer = createTransferCheckedInstruction(
    payerAta, mintKp.publicKey, bobAta, payer.publicKey, 15, 0, [], TOKEN_2022_PROGRAM_ID
  );
  await addExtraAccountMetasForExecute(
    connection, reenterTransfer, PROGRAM_ID, payerAta, mintKp.publicKey, bobAta, payer.publicKey, 15, "confirmed"
  );
  await sendTx(
    connection,
    [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), reenterTransfer],
    [payer],
    "transfer 15 shares payer -> Bob (post-burn re-entry)"
  );
  await sendTx(
    connection,
    [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: splitterInfo, lamports: 60_000_000 })],
    [payer],
    "deposit Stream 4 (60,000,000 lamports)"
  );
  await sendTx(
    connection,
    [withdrawIx(bob.publicKey, bob.publicKey, bobAta)],
    [payer, bob],
    "Bob withdraws Stream 4 share after post-burn re-entry (expected +15M -> 31M total)"
  );
  const bobFinal = await connection.getBalance(bob.publicKey);
  console.log(`Bob final balance after post-burn re-entry + Stream 4: ${bobFinal} (expected 31,000,000)`);
  assert.equal(bobFinal, 31_000_000, "Bob must receive exact 15M from Stream 4 without past withdrawn corrupting accrual");

  console.log("\n  PASS  Solana Devnet SPL Token-2022 Live E2E: H4 (griefing-proof late genesis reg) + Burn Reconciliation + L2 + L3 verified on-chain!");

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### Solana Devnet SPL Token-2022 Transfer-Hook Live E2E — PASS",
        `- **Program ID**: \`${PROGRAM_ID.toBase58()}\``,
        `- **Initialize Tx (Fixed Supply + Hook Authority)**: https://solscan.io/tx/${initSig}?cluster=devnet`,
        `- **Late Genesis Registration (Post 1-Lamport Griefing)**: https://solscan.io/tx/${lateRegSig}?cluster=devnet`,
        `- **FTDP-L3 Delegated Transfer Tx**: https://solscan.io/tx/${delSig}?cluster=devnet`,
        `- **FTDP-L2 Alice Self-Signed Claim Tx**: https://solscan.io/tx/${aliceWSig}?cluster=devnet`,
        `- **Token-2022 BurnChecked (supply 100 -> 60) Tx**: https://solscan.io/tx/${burnSig}?cluster=devnet`,
        "",
      ].join("\n")
    );
  }
}

main().catch((err) => {
  console.error("Solana Devnet SPL E2E failed:", err);
  process.exit(1);
});
