use ftdp_risc0_core::{UnionEpochJournal, UnionEpochWitness};
use ftdp_risc0_methods::{FTDP_UNION_GUEST_ELF, FTDP_UNION_GUEST_ID};
use risc0_zkvm::{default_prover, ExecutorEnv, ProverOpts};
use serde::Serialize;
use std::env;
use std::fs;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportedGroth16Receipt {
    union_id: String,
    epoch_id: u64,
    image_id: String,
    journal: UnionEpochJournal,
    journal_hex: String,
    seal_hex: String,
    proof_mode: &'static str,
}

fn image_id_to_hex(words: [u32; 8]) -> String {
    let mut bytes = Vec::with_capacity(32);
    for w in words {
        bytes.extend_from_slice(&w.to_le_bytes());
    }
    format!("0x{}", hex::encode(bytes))
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("Usage: ftdp-risc0-prover <witness.json> <output-receipt.json> [--groth16]");
        eprintln!("Set BONSAI_API_KEY + BONSAI_API_URL to prove remotely via RISC Zero Bonsai / Boundless.");
        std::process::exit(1);
    }

    let witness_json = fs::read_to_string(&args[1]).expect("Failed to read witness JSON");
    let witness: UnionEpochWitness = serde_json::from_str(&witness_json).expect("Invalid witness JSON");
    let use_groth16 = args.iter().any(|a| a == "--groth16");

    let exec_env = ExecutorEnv::builder()
        .write(&witness)
        .expect("Failed to serialize witness")
        .build()
        .expect("Failed to build ExecutorEnv");

    let prover = default_prover();
    let opts = if use_groth16 {
        ProverOpts::groth16()
    } else {
        ProverOpts::default()
    };

    let prove_info = prover
        .prove_with_opts(exec_env, FTDP_UNION_GUEST_ELF, &opts)
        .expect("RISC Zero proving failed");
    let receipt = prove_info.receipt;

    // Self-verify against pinned imageId before exporting
    receipt
        .verify(FTDP_UNION_GUEST_ID)
        .expect("Generated RISC Zero receipt failed self-verification");

    let journal: UnionEpochJournal = receipt.journal.decode().expect("Failed to decode journal");
    let seal_bytes = receipt
        .inner
        .groth16()
        .map(|g| g.seal.clone())
        .unwrap_or_default();

    let exported = ExportedGroth16Receipt {
        union_id: journal.union_id.clone(),
        epoch_id: journal.epoch_id,
        image_id: image_id_to_hex(FTDP_UNION_GUEST_ID),
        journal,
        journal_hex: format!("0x{}", hex::encode(&receipt.journal.bytes)),
        seal_hex: format!("0x{}", hex::encode(seal_bytes)),
        proof_mode: if use_groth16 {
            "risc0-groth16-verified"
        } else {
            "risc0-stark-verified"
        },
    };

    fs::write(&args[2], serde_json::to_string_pretty(&exported).unwrap())
        .expect("Failed to write exported receipt");
    println!(
        "Proved & verified FTDP RISC Zero epoch receipt -> {} (imageId: {})",
        args[2], exported.image_id
    );
}
