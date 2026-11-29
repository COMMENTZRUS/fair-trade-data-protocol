/**
 * Read-Only Solana Mainnet-Beta Preflight Checker (spends 0 SOL)
 *
 * Verifies:
 *   1. SOLANA_MAINNET_KEYPAIR_JSON decodes to a valid 64-byte Solana Ed25519 keypair
 *   2. Mainnet-Beta RPC connectivity & slot health
 *   3. Deployer balance >= 3.5 SOL (recommended 4.5-5.0 SOL for both programs + IDLs)
 *   4. Optional SQUADS_MULTISIG_AUTHORITY is a valid base58 Solana pubkey
 */
import fs from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

const RPC_URL = process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
const MIN_SOL = Number(process.env.FTDP_MIN_MAINNET_SOL || "3.5");

async function main() {
  if (!process.env.SOLANA_MAINNET_KEYPAIR_JSON) {
    throw new Error("Missing SOLANA_MAINNET_KEYPAIR_JSON secret");
  }
  const secret = Uint8Array.from(JSON.parse(process.env.SOLANA_MAINNET_KEYPAIR_JSON));
  const deployer = Keypair.fromSecretKey(secret);
  const connection = new Connection(RPC_URL, "confirmed");

  const slot = await connection.getSlot("confirmed");
  const lamports = await connection.getBalance(deployer.publicKey, "confirmed");
  const sol = lamports / 1e9;

  console.log("Mainnet RPC:      ", RPC_URL);
  console.log("Current Slot:     ", slot);
  console.log("Deployer Address: ", deployer.publicKey.toBase58());
  console.log("Deployer Balance: ", sol.toFixed(4), "SOL");

  let squadsStatus = "Not provided (pass squads_multisig_authority input when ready)";
  const squadsInput = (process.env.SQUADS_MULTISIG_AUTHORITY || "").trim();
  if (squadsInput) {
    const squadsPubkey = new PublicKey(squadsInput);
    const info = await connection.getAccountInfo(squadsPubkey, "confirmed");
    squadsStatus = info
      ? `Valid pubkey (${squadsPubkey.toBase58()}) — on-chain account found (owner: ${info.owner.toBase58()})`
      : `Valid base58 pubkey (${squadsPubkey.toBase58()}) — note: account has 0 lamports on-chain yet`;
    console.log("Squads Authority: ", squadsStatus);
  }

  const funded = sol >= MIN_SOL;
  console.log("Funding Gate:     ", funded ? `READY (>= ${MIN_SOL} SOL)` : `WAITING FOR FUNDING (need >= ${MIN_SOL} SOL, currently ${sol.toFixed(4)} SOL)`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "### FTDP Solana Mainnet-Beta Preflight Check",
        `- **Deployer Public Address**: \`${deployer.publicKey.toBase58()}\``,
        `- **Mainnet Balance**: \`${sol.toFixed(4)} SOL\` (${funded ? "READY" : `Fund with >= ${MIN_SOL} SOL`})`,
        `- **Squads v4 Multisig**: ${squadsStatus}`,
        `- **RPC Slot**: \`${slot}\``,
        "",
      ].join("\n")
    );
  }
}

main().catch((err) => {
  console.error("Mainnet preflight failed:", err);
  process.exit(1);
});
