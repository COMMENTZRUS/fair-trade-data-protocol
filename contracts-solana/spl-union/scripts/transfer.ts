import * as anchor from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  addExtraAccountMetasForExecute,
  createAssociatedTokenAccountInstruction,
  createTransferCheckedInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
} from "@solana/spl-token";

if (!process.env.FTDP_SPLITTER_PROGRAM_ID) {
  throw new Error("Set FTDP_SPLITTER_PROGRAM_ID env var to your deployed spl-union program ID");
}
const SPLITTER_PROGRAM_ID = new PublicKey(process.env.FTDP_SPLITTER_PROGRAM_ID);

async function main() {
  const mint = new PublicKey(process.argv[2]);
  const amount = BigInt(process.argv[3]);
  const recipient = new PublicKey(process.argv[4]);

  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const payer = provider.wallet as anchor.Wallet;

  const mintInfo = await getMint(connection, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
  const sourceAta = getAssociatedTokenAddressSync(mint, payer.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const destAta = getAssociatedTokenAddressSync(mint, recipient, false, TOKEN_2022_PROGRAM_ID);

  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }));

  // Create dest ATA if needed (note: recipient must also call register(destAta) before transfer)
  try {
    await getAccount(connection, destAta, "confirmed", TOKEN_2022_PROGRAM_ID);
  } catch {
    console.log("Creating recipient ATA:", destAta.toString());
    tx.add(
      createAssociatedTokenAccountInstruction(
        payer.publicKey,
        destAta,
        recipient,
        mint,
        TOKEN_2022_PROGRAM_ID,
        ASSOCIATED_TOKEN_PROGRAM_ID
      )
    );
  }

  // Build Token-2022 transferChecked instruction and resolve ExtraAccountMetaList from chain
  const transferIx = createTransferCheckedInstruction(
    sourceAta,
    mint,
    destAta,
    payer.publicKey,
    amount,
    mintInfo.decimals,
    [],
    TOKEN_2022_PROGRAM_ID
  );

  await addExtraAccountMetasForExecute(
    connection,
    transferIx,
    SPLITTER_PROGRAM_ID,
    sourceAta,
    mint,
    destAta,
    payer.publicKey,
    amount,
    "confirmed"
  );

  tx.add(transferIx);

  const sig = await sendAndConfirmTransaction(connection, tx, [payer.payer]);
  console.log("Transfer complete:", sig);
}

main().catch(console.error);
