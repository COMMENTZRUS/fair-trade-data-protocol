/**
 * Sweep remaining SOL from the FTDP Mainnet-Beta deployer keypair back to a target wallet.
 * Computes exact fee via getFeeForMessage so 100% of remaining lamports are returned cleanly.
 */
import fs from "node:fs";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

const RPC_URL = process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";

async function main() {
  if (!process.env.SOLANA_MAINNET_KEYPAIR_JSON) {
    throw new Error("Missing SOLANA_MAINNET_KEYPAIR_JSON");
  }
  const recipientStr = (process.env.SWEEP_RECIPIENT || "").trim();
  if (!recipientStr) {
    throw new Error("Missing SWEEP_RECIPIENT");
  }

  const deployer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(process.env.SOLANA_MAINNET_KEYPAIR_JSON))
  );
  const recipient = new PublicKey(recipientStr);
  const connection = new Connection(RPC_URL, "confirmed");

  const balance = await connection.getBalance(deployer.publicKey, "confirmed");
  console.log("Deployer:  ", deployer.publicKey.toBase58());
  console.log("Recipient: ", recipient.toBase58());
  console.log("Balance:   ", balance, "lamports", `(${(balance / 1e9).toFixed(9)} SOL)`);

  if (balance <= 5_000) {
    console.log("Nothing left to sweep (balance <= 5000 lamports).");
    return;
  }

  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const probeTx = new Transaction({
    feePayer: deployer.publicKey,
    recentBlockhash: blockhash,
  }).add(
    SystemProgram.transfer({
      fromPubkey: deployer.publicKey,
      toPubkey: recipient,
      lamports: balance - 5_000,
    })
  );

  const feeRes = await connection.getFeeForMessage(probeTx.compileMessage(), "confirmed");
  const fee = feeRes?.value ?? 5_000;
  const sendLamports = balance - fee;
  if (sendLamports <= 0) {
    throw new Error(`Balance (${balance}) too low to cover fee (${fee})`);
  }

  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: deployer.publicKey,
      toPubkey: recipient,
      lamports: sendLamports,
    })
  );

  const sig = await sendAndConfirmTransaction(connection, tx, [deployer], {
    commitment: "confirmed",
  });

  const remaining = await connection.getBalance(deployer.publicKey, "confirmed");
  console.log("Swept:     ", sendLamports, "lamports", `(${(sendLamports / 1e9).toFixed(9)} SOL)`);
  console.log("Fee:       ", fee, "lamports");
  console.log("Remaining: ", remaining, "lamports");
  console.log("SWEEP_TX_URL=https://solscan.io/tx/" + sig);

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### Mainnet Deployer SOL Sweep Complete",
        `- **From**: \`${deployer.publicKey.toBase58()}\``,
        `- **To**: \`${recipient.toBase58()}\``,
        `- **Amount Returned**: \`${(sendLamports / 1e9).toFixed(9)} SOL\` (\`${sendLamports}\` lamports)`,
        `- **Solscan Tx**: https://solscan.io/tx/${sig}`,
        `- **Remaining Deployer Balance**: \`${remaining}\` lamports`,
        "",
      ].join("\n")
    );
  }
}

main().catch((err) => {
  console.error("Sweep failed:", err);
  process.exit(1);
});
