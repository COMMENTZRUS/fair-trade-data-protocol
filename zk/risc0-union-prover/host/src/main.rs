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
    stark_attestation: Option<String>,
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
    #[serde(default)]
    zk_claim: Option<WitnessBundleClaim>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WitnessBundleClaim {
    claim_digest: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevocationsResponse {
    #[serde(default)]
    revocations: Vec<RevocationEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevocationEntry {
    union_id: String,
    user_pubkey_hash: String,
    consent_hash: String,
}

/// Pure-Rust RFC 2104 HMAC-SHA256 matching `computeStarkWorkerAttestation` on `ftdp-node`.
fn hmac_sha256_hex(secret: &[u8], message: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if secret.len() > BLOCK_SIZE {
        let digest = Sha256::digest(secret);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    hex::encode(outer.finalize())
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

fn is_allowed_node_url(url: &str) -> bool {
    if url.starts_with("https://") {
        return true;
    }
    url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost")
}

fn prove_witness(
    witness: &UnionEpochWitness,
    use_groth16: bool,
    worker_secret: Option<&str>,
    claim_digest_hint: Option<&str>,
) -> Result<ExportedRisc0Receipt, String> {
    let exec_env = ExecutorEnv::builder()
        .write(witness)
        .map_err(|e| format!("Failed to serialize witness: {}", e))?
        .build()
        .map_err(|e| format!("Failed to build ExecutorEnv: {}", e))?;

    let prover = default_prover();
    let opts = if use_groth16 {
        ProverOpts::groth16()
    } else {
        ProverOpts::succinct()
    };

    let prove_info = prover
        .prove_with_opts(exec_env, FTDP_UNION_GUEST_ELF, &opts)
        .map_err(|e| format!("RISC Zero proving failed: {}", e))?;
    let receipt = prove_info.receipt;

    receipt
        .verify(FTDP_UNION_GUEST_ID)
        .map_err(|e| format!("Generated RISC Zero receipt failed self-verification: {}", e))?;

    let journal: UnionEpochJournal = receipt
        .journal
        .decode()
        .map_err(|e| format!("Failed to decode journal: {}", e))?;
    let canonical_journal_json =
        serde_json::to_vec(&journal).map_err(|e| format!("Failed to encode journal JSON: {}", e))?;
    let serialized_receipt =
        serde_json::to_vec(&receipt).map_err(|e| format!("Failed to serialize receipt: {}", e))?;
    let stark_hash = format!("0x{}", hex::encode(Sha256::digest(&serialized_receipt)));
    let seal_bytes = receipt
        .inner
        .groth16()
        .map(|g| g.seal.clone())
        .unwrap_or_default();

    let stark_attestation = match (worker_secret, claim_digest_hint) {
        (Some(secret), Some(claim_digest)) if !secret.is_empty() => {
            let msg = format!(
                "ftdp:stark-attest:v1:{}:{}:{}",
                journal.union_id,
                claim_digest.to_ascii_lowercase(),
                stark_hash.to_ascii_lowercase()
            );
            Some(hmac_sha256_hex(secret.as_bytes(), msg.as_bytes()))
        }
        _ => None,
    };

    let prover_host = env::var("RAILWAY_SERVICE_NAME")
        .or_else(|_| env::var("HOSTNAME"))
        .unwrap_or_else(|_| "railway-risc0-stark-worker".to_string());

    Ok(ExportedRisc0Receipt {
        union_id: journal.union_id.clone(),
        epoch_id: journal.epoch_id,
        image_id: image_id_to_hex(FTDP_UNION_GUEST_ID),
        journal,
        journal_hex: format!("0x{}", hex::encode(canonical_journal_json)),
        proof_mode: if use_groth16 {
            "risc0-groth16-verified"
        } else {
            "risc0-stark-verified"
        },
        stark_verified: true,
        stark_receipt_hash: stark_hash,
        stark_attestation,
        stark_prover_host: prover_host,
        seal_hex: format!("0x{}", hex::encode(seal_bytes)),
    })
}

fn run_railway_daemon() -> Result<(), String> {
    let api_base = env::var("FTDP_NODE_URL")
        .unwrap_or_else(|_| "https://ftdp-node-production.up.railway.app".to_string())
        .trim_end_matches('/')
        .to_string();
    if !is_allowed_node_url(&api_base) {
        return Err(format!("FTDP_NODE_URL must use https:// (got {})", api_base));
    }
    let api_key = env::var("FTDP_API_KEY").map_err(|_| "FTDP_API_KEY env var is required in --daemon mode".to_string())?;
    let worker_secret = env::var("FTDP_ZK_WORKER_SECRET").ok();
    let interval_sec: u64 = env::var("FTDP_PROVE_INTERVAL_SEC")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(900);

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build();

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
        let rev_url = format!("{}/v1/consent/revocations?limit=500", api_base);
        let live_revocations: Vec<RevocationEntry> = agent
            .get(&rev_url)
            .call()
            .ok()
            .and_then(|r| r.into_json::<RevocationsResponse>().ok())
            .map(|p| p.revocations)
            .unwrap_or_default();

        let bundle_url = format!("{}/v1/passport/witness-bundle", api_base);
        match agent.get(&bundle_url).call() {
            Ok(resp) => match resp.into_json::<WitnessBundleResponse>() {
                Ok(bundle) => {
                    for u in bundle.unions {
                        if u.pii_fields != 0 {
                            eprintln!("SKIP {} — non-zero pii_fields detected!", u.union_id);
                            continue;
                        }
                        let consent_root = normalize_hex32(&u.consent_root);
                        let schema_hash = normalize_hex32(&u.schema_hash);
                        let mut forced_revocations: Vec<String> = Vec::new();
                        for r in &live_revocations {
                            if r.union_id == "*" || r.union_id == u.union_id {
                                forced_revocations.push(r.user_pubkey_hash.clone());
                                forced_revocations.push(r.consent_hash.clone());
                            }
                        }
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
                                weight: u.signal_count.clamp(1, 1_000_000),
                            }],
                            forced_revocations,
                        };

                        let claim_hint = u.zk_claim.as_ref().map(|c| c.claim_digest.as_str());
                        println!("Proving RISC Zero STARK for {} (epoch {})...", u.union_id, epoch_counter);
                        let exported = match prove_witness(&witness, false, worker_secret.as_deref(), claim_hint) {
                            Ok(exp) => exp,
                            Err(e) => {
                                eprintln!("Proving failed for {}: {}", u.union_id, e);
                                continue;
                            }
                        };

                        let payload = match serde_json::to_value(&exported) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("JSON encode failed for {}: {}", u.union_id, e);
                                continue;
                            }
                        };

                        let post_url = format!("{}/v1/zk/receipts", api_base);
                        match agent
                            .post(&post_url)
                            .set("x-ftdp-api-key", &api_key)
                            .send_json(payload)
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
        if let Err(e) = run_railway_daemon() {
            eprintln!("Daemon error: {}", e);
            std::process::exit(1);
        }
        return;
    }

    if args.len() < 3 {
        eprintln!("Usage:");
        eprintln!("  ftdp-risc0-prover --daemon                                (Railway self-hosted STARK worker)");
        eprintln!("  ftdp-risc0-prover <witness.json> <receipt.json> [--groth16] (Single-shot CLI prover)");
        std::process::exit(1);
    }

    let witness_json = match fs::read_to_string(&args[1]) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Failed to read witness JSON: {}", e);
            std::process::exit(1);
        }
    };
    let witness: UnionEpochWitness = match serde_json::from_str(&witness_json) {
        Ok(w) => w,
        Err(e) => {
            eprintln!("Invalid witness JSON: {}", e);
            std::process::exit(1);
        }
    };
    let use_groth16 = args.iter().any(|a| a == "--groth16");
    let worker_secret = env::var("FTDP_ZK_WORKER_SECRET").ok();

    let exported = match prove_witness(&witness, use_groth16, worker_secret.as_deref(), None) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("{}", e);
            std::process::exit(1);
        }
    };
    let serialized = match serde_json::to_string_pretty(&exported) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Failed to format receipt JSON: {}", e);
            std::process::exit(1);
        }
    };
    if let Err(e) = fs::write(&args[2], serialized) {
        eprintln!("Failed to write exported receipt: {}", e);
        std::process::exit(1);
    }
    println!(
        "Proved & verified FTDP RISC Zero epoch receipt -> {} (mode: {}, imageId: {})",
        args[2], exported.proof_mode, exported.image_id
    );
}
