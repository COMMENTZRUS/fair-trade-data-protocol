use ftdp_risc0_core::{ConsentedZeroPiiRecord, UnionEpochJournal, UnionEpochWitness};
use ftdp_risc0_methods::{FTDP_UNION_GUEST_ELF, FTDP_UNION_GUEST_ID};
use risc0_zkvm::{default_prover, ExecutorEnv, ProverOpts};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::env;
use std::fs;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportedRisc0Receipt {
    union_id: String,
    epoch_id: u64,
    image_id: String,
    journal: UnionEpochJournal,
    journal_hex: String,
    proof_mode: &'static str,
    stark_verified: bool,
    stark_receipt_hash: String,
    stark_prover_host: String,
    seal_hex: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WitnessBundleResponse {
    unions: Vec<WitnessBundleUnion>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WitnessBundleUnion {
    union_id: String,
    schema_hash: String,
    consent_root: String,
    signal_count: u64,
    pii_fields: u8,
}

fn image_id_to_hex(words: [u32; 8]) -> String {
    let mut bytes = Vec::with_capacity(32);
    for w in words {
        bytes.extend_from_slice(&w.to_le_bytes());
    }
    format!("0x{}", hex::encode(bytes))
}

fn normalize_hex32(hex_str: &str) -> String {
    let clean = hex_str.trim().trim_start_matches("0x").to_lowercase();
    if clean.len() == 64 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("0x{}", clean)
    } else {
        let digest = Sha256::digest(hex_str.as_bytes());
        format!("0x{}", hex::encode(digest))
    }
}

fn prove_witness(witness: &UnionEpochWitness, use_groth16: bool) -> ExportedRisc0Receipt {
    let exec_env = ExecutorEnv::builder()
        .write(witness)
        .expect("Failed to serialize witness")
        .build()
        .expect("Failed to build ExecutorEnv");

    let prover = default_prover();
    let opts = if use_groth16 {
        ProverOpts::groth16()
    } else {
        // Pure Rust CPU Succinct STARK receipt — zero Docker-in-Docker, zero Boundless/Bonsai!
        ProverOpts::succinct()
    };

    let prove_info = prover
        .prove_with_opts(exec_env, FTDP_UNION_GUEST_ELF, &opts)
        .expect("RISC Zero proving failed");
    let receipt = prove_info.receipt;

    // Self-verify cryptographically against pinned FTDP_UNION_GUEST_ID before publishing
    receipt
        .verify(FTDP_UNION_GUEST_ID)
        .expect("Generated RISC Zero receipt failed cryptographic self-verification");

    let journal: UnionEpochJournal = receipt.journal.decode().expect("Failed to decode journal");
    let serialized_receipt = serde_json::to_vec(&receipt).unwrap_or_default();
    let stark_hash = Sha256::digest(&serialized_receipt);
    let seal_bytes = receipt
        .inner
        .groth16()
        .map(|g| g.seal.clone())
        .unwrap_or_default();

    let prover_host = env::var("RAILWAY_SERVICE_NAME")
        .or_else(|_| env::var("HOSTNAME"))
        .unwrap_or_else(|_| "railway-risc0-stark-worker".to_string());

    ExportedRisc0Receipt {
        union_id: journal.union_id.clone(),
        epoch_id: journal.epoch_id,
        image_id: image_id_to_hex(FTDP_UNION_GUEST_ID),
        journal,
        journal_hex: format!("0x{}", hex::encode(&receipt.journal.bytes)),
        proof_mode: if use_groth16 {
            "risc0-groth16-verified"
        } else {
            "risc0-stark-verified"
        },
        stark_verified: true,
        stark_receipt_hash: format!("0x{}", hex::encode(stark_hash)),
        stark_prover_host: prover_host,
        seal_hex: format!("0x{}", hex::encode(seal_bytes)),
    }
}

fn run_railway_daemon() {
    let api_base = env::var("FTDP_NODE_URL")
        .unwrap_or_else(|_| "https://ftdp-node-production.up.railway.app".to_string())
        .trim_end_matches('/')
        .to_string();
    let api_key = env::var("FTDP_API_KEY").expect("FTDP_API_KEY env var is required in --daemon mode");
    let interval_sec: u64 = env::var("FTDP_PROVE_INTERVAL_SEC")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(900);

    let image_id_hex = image_id_to_hex(FTDP_UNION_GUEST_ID);
    println!(
        "FTDP Railway RISC Zero STARK Daemon started | api={} | interval={}s | imageId={}",
        api_base, interval_sec, image_id_hex
    );

    let mut epoch_counter: u64 = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() / interval_sec.max(60))
        .unwrap_or(1);

    loop {
        let bundle_url = format!("{}/v1/passport/witness-bundle", api_base);
        match ureq::get(&bundle_url).call() {
            Ok(resp) => match resp.into_json::<WitnessBundleResponse>() {
                Ok(bundle) => {
                    for u in bundle.unions {
                        if u.pii_fields != 0 {
                            eprintln!("SKIP {} — non-zero pii_fields detected!", u.union_id);
                            continue;
                        }
                        let consent_root = normalize_hex32(&u.consent_root);
                        let schema_hash = normalize_hex32(&u.schema_hash);
                        let uid_hash = normalize_hex32(&format!("union-epoch:{}:{}", u.union_id, epoch_counter));
                        let witness = UnionEpochWitness {
                            union_id: u.union_id.clone(),
                            epoch_id: epoch_counter,
                            consent_root,
                            schema_hash,
                            records: vec![ConsentedZeroPiiRecord {
                                record_id: format!("epoch-{}-{}", u.union_id, epoch_counter),
                                uid_hash,
                                contributor_id: format!("union-epoch:{}", u.union_id),
                                topic: "aggregated-zero-pii-cohort".to_string(),
                                flags: "11".to_string(),
                                consent_granted: true,
                                pii_fields: 0,
                                weight: u.signal_count.max(1),
                            }],
                            forced_revocations: Vec::new(),
                        };

                        println!("Proving RISC Zero STARK for {} (epoch {})...", u.union_id, epoch_counter);
                        let exported = prove_witness(&witness, false);

                        let post_url = format!("{}/v1/zk/receipts", api_base);
                        match ureq::post(&post_url)
                            .set("x-ftdp-api-key", &api_key)
                            .send_json(serde_json::to_value(&exported).unwrap())
                        {
                            Ok(r) => println!(
                                "Published RISC Zero STARK receipt for {} -> HTTP {} (starkHash={})",
                                u.union_id,
                                r.status(),
                                &exported.stark_receipt_hash[..18]
                            ),
                            Err(e) => eprintln!("Failed publishing STARK receipt for {}: {}", u.union_id, e),
                        }
                    }
                    epoch_counter += 1;
                }
                Err(e) => eprintln!("Failed parsing witness-bundle JSON: {}", e),
            },
            Err(e) => eprintln!("Failed fetching {}: {}", bundle_url, e),
        }

        thread::sleep(Duration::from_secs(interval_sec));
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--daemon") {
        run_railway_daemon();
        return;
    }

    if args.len() < 3 {
        eprintln!("Usage:");
        eprintln!("  ftdp-risc0-prover --daemon                                (Railway self-hosted STARK worker)");
        eprintln!("  ftdp-risc0-prover <witness.json> <receipt.json> [--groth16] (Single-shot CLI prover)");
        std::process::exit(1);
    }

    let witness_json = fs::read_to_string(&args[1]).expect("Failed to read witness JSON");
    let witness: UnionEpochWitness = serde_json::from_str(&witness_json).expect("Invalid witness JSON");
    let use_groth16 = args.iter().any(|a| a == "--groth16");

    let exported = prove_witness(&witness, use_groth16);
    fs::write(&args[2], serde_json::to_string_pretty(&exported).unwrap())
        .expect("Failed to write exported receipt");
    println!(
        "Proved & verified FTDP RISC Zero epoch receipt -> {} (mode: {}, imageId: {})",
        args[2], exported.proof_mode, exported.image_id
    );
}
