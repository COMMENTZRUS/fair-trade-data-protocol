use ftdp_risc0_core::{verify_and_aggregate_epoch, UnionEpochWitness};
use risc0_zkvm::guest::env;

fn main() {
    // 1. Read private Data Union epoch witness inside the RISC Zero zkVM
    let witness: UnionEpochWitness = env::read();

    // 2. Enforce zero-PII (pii_fields == 0), explicit opt-in consent, and exact USDC share-weight math
    let journal = verify_and_aggregate_epoch(&witness)
        .expect("FTDP RISC Zero zkVM invariant failed: zero-PII or consent check rejected");

    // 3. Commit public journal (hashed into ReceiptClaim -> verified by ftdp-node & Browser Light Nodes)
    env::commit(&journal);
}
