use ftdp_risc0_core::{
    format_revocation_tuple, ConsentedZeroPiiRecord, UnionEpochJournal, UnionEpochWitness,
};
use ftdp_risc0_methods::{FTDP_UNION_GUEST_ELF, FTDP_UNION_GUEST_ID};
use risc0_zkvm::{default_prover, is_dev_mode, ExecutorEnv, InnerReceipt, ProverOpts};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const REVOCATION_PAGE_LIMIT: usize = 500;
const MAX_REVOCATION_PAGES: usize = 100;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportedRisc0Receipt {
    union_id: String,
    epoch_id: u64,
    image_id: String,
    journal: UnionEpochJournal,
    /// Exact raw bytes committed inside the zkVM (`receipt.journal.bytes`), hashed directly into
    /// `ReceiptClaim.output.journalDigest` and bound by `stark_attestation`.
    journal_hex: String,
    /// Informational canonical camelCase JSON encoding of `journal` (NOT hashed into ReceiptClaim).
    journal_json_hex: String,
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
    #[allow(dead_code)]
    signal_count: u64,
    pii_fields: u8,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevocationsResponse {
    #[serde(default)]
    revocations: Vec<RevocationEntry>,
    #[serde(default)]
    revoked_count: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevocationEntry {
    union_id: String,
    user_pubkey_hash: String,
    consent_hash: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RecordsInput {
    ByUnion(BTreeMap<String, Vec<ConsentedZeroPiiRecord>>),
    Flat(Vec<ConsentedZeroPiiRecord>),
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

fn image_id_to_bytes(words: [u32; 8]) -> [u8; 32] {
    let mut bytes = [0u8; 32];
    for (i, w) in words.iter().enumerate() {
        bytes[i * 4..(i + 1) * 4].copy_from_slice(&w.to_le_bytes());
    }
    bytes
}

fn image_id_to_hex(words: [u32; 8]) -> String {
    format!("0x{}", hex::encode(image_id_to_bytes(words)))
}

/// Official RISC Zero `tagged_struct(tag, down, data)` matching `node/src/agentic/risc0Verifier.ts`.
fn risc0_tagged_struct(tag: &str, down: &[[u8; 32]], data: &[u8]) -> [u8; 32] {
    let tag_digest = Sha256::digest(tag.as_bytes());
    let mut hasher = Sha256::new();
    hasher.update(tag_digest);
    for child in down {
        hasher.update(child);
    }
    hasher.update(data);
    hasher.update((down.len() as u16).to_le_bytes());
    let out = hasher.finalize();
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&out);
    bytes
}

/// Computes the exact RISC Zero v3.2 `ReceiptClaim` digest from `(image_id, committed_journal_bytes)`.
/// `committed_journal_bytes` MUST be `receipt.journal.bytes` so the digest matches the zkVM receipt
/// cryptographically (NOT re-encoded JSON).
fn compute_risc0_claim_digest_hex(image_id_words: [u32; 8], committed_journal_bytes: &[u8]) -> String {
    let zero32 = [0u8; 32];
    let image_id_bytes = image_id_to_bytes(image_id_words);
    let journal_digest_raw = Sha256::digest(committed_journal_bytes);
    let mut journal_digest = [0u8; 32];
    journal_digest.copy_from_slice(&journal_digest_raw);

    let post_state = risc0_tagged_struct("risc0.SystemState", &[zero32], &[0u8; 4]);
    let output_digest = risc0_tagged_struct("risc0.Output", &[journal_digest, zero32], &[]);
    let claim_digest = risc0_tagged_struct(
        "risc0.ReceiptClaim",
        &[zero32, image_id_bytes, post_state, output_digest],
        &[0u8; 8],
    );
    format!("0x{}", hex::encode(claim_digest))
}

fn parse_hex32_strict(field: &str, raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let hex_body = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")).unwrap_or(trimmed);
    if hex_body.len() != 64 || !hex_body.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid {} (expected 32-byte hex string, failing closed)",
            field
        ));
    }
    Ok(format!("0x{}", hex_body.to_ascii_lowercase()))
}

fn is_dev_mode_requested() -> bool {
    let env_enabled = env::var("RISC0_DEV_MODE")
        .ok()
        .map(|v| {
            let norm = v.trim().to_ascii_lowercase();
            !norm.is_empty() && norm != "0" && norm != "false" && norm != "no"
        })
        .unwrap_or(false);
    is_dev_mode() || env_enabled
}

fn is_allowed_node_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw.trim()) else {
        return false;
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return false;
    }
    match parsed.scheme() {
        "https" => parsed.has_host(),
        "http" if !is_production_env() => matches!(
            parsed.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1")
        ),
        _ => false,
    }
}

fn is_production_env() -> bool {
    let is_prod = |key: &str| {
        env::var(key)
            .ok()
            .map(|v| v.trim().eq_ignore_ascii_case("production"))
            .unwrap_or(false)
    };
    let has_railway = env::var("RAILWAY_ENVIRONMENT")
        .ok()
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    is_prod("NODE_ENV") || is_prod("FTDP_ENV") || has_railway
}

fn extract_flag_value(args: &[String], flag: &str) -> Option<String> {
    let prefix = format!("{}=", flag);
    let mut i = 1;
    while i < args.len() {
        if args[i] == flag && i + 1 < args.len() {
            return Some(args[i + 1].clone());
        }
        if let Some(rest) = args[i].strip_prefix(&prefix) {
            return Some(rest.to_string());
        }
        i += 1;
    }
    None
}

fn load_records_input(
    records_file: Option<&str>,
    allow_dev_synthetic_demo: bool,
) -> Result<Option<RecordsInput>, String> {
    let raw_json = if let Some(path) = records_file {
        Some(
            fs::read_to_string(path)
                .map_err(|e| format!("Failed to read --records-file {}: {}", path, e))?,
        )
    } else {
        match env::var("FTDP_ZK_RECORDS_JSON") {
            Ok(val) if !val.trim().is_empty() => Some(val),
            _ => None,
        }
    };

    match raw_json {
        Some(json) => {
            let parsed: RecordsInput = serde_json::from_str(&json)
                .map_err(|e| format!("Invalid records JSON input: {}", e))?;
            Ok(Some(parsed))
        }
        None if allow_dev_synthetic_demo => {
            if is_production_env() {
                return Err(
                    "--allow-dev-synthetic-demo is forbidden in production / Railway environments"
                        .to_string(),
                );
            }
            eprintln!(
                "WARNING: --allow-dev-synthetic-demo active; proving synthetic smoke record only (NOT valid for production attestation)."
            );
            Ok(None)
        }
        None => Err(
            "Real records input is required in --daemon mode: pass --records-file <path> or set FTDP_ZK_RECORDS_JSON (synthetic smoke requires explicit --allow-dev-synthetic-demo outside production)."
                .to_string(),
        ),
    }
}

/// Fetches ALL revocation pages from `/v1/consent/revocations`, failing closed on any HTTP, JSON,
/// duplicate/ignored-offset, or pagination-truncation error (never silently defaulting to empty revocations).
fn fetch_all_revocations(agent: &ureq::Agent, api_base: &str) -> Result<Vec<RevocationEntry>, String> {
    let mut all: Vec<RevocationEntry> = Vec::new();
    let mut seen_tuples: BTreeSet<String> = BTreeSet::new();
    let mut offset: usize = 0;
    let mut expected_total: Option<u64> = None;
    let mut last_page_len: usize = 0;

    for _page in 0..MAX_REVOCATION_PAGES {
        let rev_url = format!(
            "{}/v1/consent/revocations?limit={}&offset={}",
            api_base, REVOCATION_PAGE_LIMIT, offset
        );
        let resp = agent
            .get(&rev_url)
            .call()
            .map_err(|e| format!("Failed fetching revocations page at offset {}: {}", offset, e))?;
        if resp.status() < 200 || resp.status() >= 300 {
            return Err(format!(
                "Revocations endpoint returned HTTP {} at offset {}",
                resp.status(),
                offset
            ));
        }
        let body: RevocationsResponse = resp
            .into_json()
            .map_err(|e| format!("Failed parsing revocations JSON at offset {}: {}", offset, e))?;

        if expected_total.is_none() {
            expected_total = body.revoked_count;
        }
        let page_len = body.revocations.len();
        last_page_len = page_len;

        if page_len == 0 {
            if let Some(total) = expected_total {
                if (all.len() as u64) < total {
                    return Err(format!(
                        "Incomplete revocations pagination: received {} of {} entries",
                        all.len(),
                        total
                    ));
                }
            }
            return Ok(all);
        }

        let mut added_on_page = 0usize;
        for entry in body.revocations {
            let tuple = format_revocation_tuple(
                &entry.union_id,
                &entry.user_pubkey_hash,
                &entry.consent_hash,
            );
            if !seen_tuples.insert(tuple) {
                return Err(format!(
                    "Duplicate revocation tuple returned at offset {} (pagination offset ignored or unstable)",
                    offset
                ));
            }
            all.push(entry);
            added_on_page += 1;
        }
        if added_on_page == 0 {
            return Err(format!(
                "Revocations pagination stalled at offset {} (no new entries)",
                offset
            ));
        }
        offset += page_len;

        if let Some(total) = expected_total {
            if (offset as u64) >= total {
                if (all.len() as u64) < total {
                    return Err(format!(
                        "Incomplete revocations pagination: received {} of {} unique entries",
                        all.len(),
                        total
                    ));
                }
                return Ok(all);
            }
        } else if page_len < REVOCATION_PAGE_LIMIT {
            return Ok(all);
        }
    }

    if let Some(total) = expected_total {
        if (all.len() as u64) < total {
            return Err(format!(
                "Revocations exceeded pagination cap ({} pages); received {} of {}",
                MAX_REVOCATION_PAGES,
                all.len(),
                total
            ));
        }
    }
    if last_page_len == REVOCATION_PAGE_LIMIT {
        return Err(format!(
            "Revocations hit pagination cap ({} pages) with a full final page ({} entries); refusing possible truncation",
            MAX_REVOCATION_PAGES,
            last_page_len
        ));
    }
    Ok(all)
}

fn prove_witness(
    witness: &UnionEpochWitness,
    use_groth16: bool,
    worker_secret: Option<&str>,
    allow_dev_receipts: bool,
) -> Result<ExportedRisc0Receipt, String> {
    if is_dev_mode_requested() && (is_production_env() || !allow_dev_receipts) {
        return Err(
            "RISC0_DEV_MODE is forbidden (refusing unverified FakeReceipt; pass --allow-dev-receipts strictly outside production for local smoke tests)"
                .to_string(),
        );
    }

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

    let is_fake = matches!(receipt.inner, InnerReceipt::Fake(_));
    if is_fake && (is_production_env() || !allow_dev_receipts) {
        return Err(
            "Generated InnerReceipt::Fake rejected (refusing to attest unverified dev receipt)"
                .to_string(),
        );
    }

    receipt
        .verify(FTDP_UNION_GUEST_ID)
        .map_err(|e| format!("Generated RISC Zero receipt failed self-verification: {}", e))?;

    let journal: UnionEpochJournal = receipt
        .journal
        .decode()
        .map_err(|e| format!("Failed to decode journal: {}", e))?;
    let journal_bytes = &receipt.journal.bytes;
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

    // Sign the exact ReceiptClaim derived from (FTDP_UNION_GUEST_ID, receipt.journal.bytes).
    // Never sign HMAC attestations for FakeReceipt dev outputs.
    let claim_digest = compute_risc0_claim_digest_hex(FTDP_UNION_GUEST_ID, journal_bytes);
    let stark_attestation = if is_fake {
        None
    } else {
        match worker_secret {
            Some(secret) if !secret.is_empty() => {
                let msg = format!(
                    "ftdp:stark-attest:v1:{}:{}:{}",
                    journal.union_id,
                    claim_digest.to_ascii_lowercase(),
                    stark_hash.to_ascii_lowercase()
                );
                Some(hmac_sha256_hex(secret.as_bytes(), msg.as_bytes()))
            }
            _ => None,
        }
    };

    let prover_host = env::var("RAILWAY_SERVICE_NAME")
        .or_else(|_| env::var("HOSTNAME"))
        .unwrap_or_else(|_| "railway-risc0-stark-worker".to_string());

    Ok(ExportedRisc0Receipt {
        union_id: journal.union_id.clone(),
        epoch_id: journal.epoch_id,
        image_id: image_id_to_hex(FTDP_UNION_GUEST_ID),
        journal,
        journal_hex: format!("0x{}", hex::encode(journal_bytes)),
        journal_json_hex: format!("0x{}", hex::encode(&canonical_journal_json)),
        proof_mode: if is_fake {
            "risc0-dev-fake"
        } else if use_groth16 {
            "risc0-groth16-verified"
        } else {
            "risc0-stark-verified"
        },
        stark_verified: !is_fake,
        stark_receipt_hash: stark_hash,
        stark_attestation,
        stark_prover_host: prover_host,
        seal_hex: format!("0x{}", hex::encode(seal_bytes)),
    })
}

fn run_railway_daemon(args: &[String]) -> Result<(), String> {
    let api_base = env::var("FTDP_NODE_URL")
        .unwrap_or_else(|_| "https://ftdp-node-production.up.railway.app".to_string())
        .trim_end_matches('/')
        .to_string();
    if !is_allowed_node_url(&api_base) {
        let safe_label = url::Url::parse(&api_base)
            .map(|u| format!("{}://{}", u.scheme(), u.host_str().unwrap_or("<invalid>")))
            .unwrap_or_else(|_| "<invalid-url>".to_string());
        return Err(format!(
            "FTDP_NODE_URL must be an https:// URL without credentials/query/fragment (loopback http:// allowed outside production only; got {})",
            safe_label
        ));
    }
    let api_key = env::var("FTDP_API_KEY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "FTDP_API_KEY env var is required in --daemon mode".to_string())?;
    if is_dev_mode_requested() {
        return Err(
            "RISC0_DEV_MODE is forbidden in --daemon mode (refusing unverified FakeReceipt proving)"
                .to_string(),
        );
    }
    let records_file = extract_flag_value(args, "--records-file");
    let allow_dev_synthetic_demo = args.iter().any(|a| a == "--allow-dev-synthetic-demo");
    let records_input = load_records_input(records_file.as_deref(), allow_dev_synthetic_demo)?;

    let worker_secret = env::var("FTDP_ZK_WORKER_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if worker_secret.is_none() && is_production_env() {
        return Err(
            "FTDP_ZK_WORKER_SECRET env var is required in production --daemon mode (refusing unattested STARK submissions)"
                .to_string(),
        );
    }
    if worker_secret.is_none() {
        eprintln!(
            "WARNING: FTDP_ZK_WORKER_SECRET is unset; ftdp-node will reject STARK receipts with 400 unverified_stark_flag."
        );
    }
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
        "FTDP Railway RISC Zero STARK Daemon started | api={} | interval={}s | imageId={} | devSynthetic={}",
        api_base,
        interval_sec,
        image_id_hex,
        records_input.is_none()
    );

    let mut epoch_counter: u64 = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(1);

    loop {
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(epoch_counter);
        epoch_counter = now_secs.max(epoch_counter.saturating_add(1));

        // Reload records file on each cycle when supplied so updated epoch exports are picked up
        let cycle_records = match records_file.as_deref() {
            Some(path) => match load_records_input(Some(path), false) {
                Ok(r) => r,
                Err(e) => {
                    eprintln!("FAIL-CLOSED: {} — skipping proving cycle", e);
                    thread::sleep(Duration::from_secs(interval_sec));
                    continue;
                }
            },
            None => match (&records_input, allow_dev_synthetic_demo) {
                (Some(_), _) => match load_records_input(None, false) {
                    Ok(r) => r,
                    Err(e) => {
                        eprintln!("FAIL-CLOSED: {} — skipping proving cycle", e);
                        thread::sleep(Duration::from_secs(interval_sec));
                        continue;
                    }
                },
                (None, true) => None,
                (None, false) => {
                    return Err("Missing records input in --daemon mode".to_string());
                }
            },
        };

        // Fail closed if revocations cannot be fetched cleanly (never silently prove with empty set)
        let live_revocations = match fetch_all_revocations(&agent, &api_base) {
            Ok(revs) => revs,
            Err(e) => {
                eprintln!("FAIL-CLOSED: {} — refusing to prove with stale/empty revocations", e);
                thread::sleep(Duration::from_secs(interval_sec));
                continue;
            }
        };

        // Preserve global revocation root parity with node/src/agentic/forceRevoke.ts:
        // include every canonical lowercase tuple `<union_id>:<user_pubkey_hash>:<consent_hash>`;
        // the zkVM guest excludes records only where rev_union == "*" or rev_union == witness.union_id.
        let forced_revocations: Vec<String> = live_revocations
            .iter()
            .map(|r| format_revocation_tuple(&r.union_id, &r.user_pubkey_hash, &r.consent_hash))
            .collect();

        let bundle_url = format!("{}/v1/passport/witness-bundle", api_base);
        match agent.get(&bundle_url).call() {
            Ok(resp) => match resp.into_json::<WitnessBundleResponse>() {
                Ok(bundle) => {
                    let union_count = bundle.unions.len();
                    for u in bundle.unions {
                        if u.pii_fields != 0 {
                            eprintln!("SKIP {} — non-zero pii_fields detected!", u.union_id);
                            continue;
                        }
                        let records = match &cycle_records {
                            Some(RecordsInput::ByUnion(map)) => match map.get(&u.union_id) {
                                Some(recs) if !recs.is_empty() => recs.clone(),
                                _ => {
                                    eprintln!(
                                        "SKIP {} — no real records supplied for union_id in records input",
                                        u.union_id
                                    );
                                    continue;
                                }
                            },
                            Some(RecordsInput::Flat(recs)) => {
                                if union_count != 1 {
                                    eprintln!(
                                        "SKIP {} — flat records array only allowed for single-union bundles (got {} unions); use a JSON object keyed by union_id",
                                        u.union_id, union_count
                                    );
                                    continue;
                                }
                                if recs.is_empty() {
                                    eprintln!("SKIP {} — records array is empty", u.union_id);
                                    continue;
                                }
                                recs.clone()
                            }
                            None => {
                                // Only reachable when explicit --allow-dev-synthetic-demo is passed outside production
                                let uid_digest = Sha256::digest(
                                    format!("dev-synthetic-demo:{}:{}", u.union_id, epoch_counter)
                                        .as_bytes(),
                                );
                                let uid_hash = format!("0x{}", hex::encode(uid_digest));
                                vec![ConsentedZeroPiiRecord {
                                    record_id: format!("dev-demo-{}-{}", u.union_id, epoch_counter),
                                    uid_hash,
                                    contributor_id: format!("dev-demo:{}", u.union_id),
                                    topic: "dev-synthetic-smoke-cohort".to_string(),
                                    flags: "11".to_string(),
                                    consent_granted: true,
                                    pii_fields: 0,
                                    weight: u.signal_count.clamp(1, 1_000_000),
                                    consent_proof: None,
                                }]
                            }
                        };

                        let consent_root = match parse_hex32_strict("consent_root", &u.consent_root) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("FAIL-CLOSED {}: {}", u.union_id, e);
                                continue;
                            }
                        };
                        let schema_hash = match parse_hex32_strict("schema_hash", &u.schema_hash) {
                            Ok(v) => v,
                            Err(e) => {
                                eprintln!("FAIL-CLOSED {}: {}", u.union_id, e);
                                continue;
                            }
                        };
                        let witness = UnionEpochWitness {
                            union_id: u.union_id.clone(),
                            epoch_id: epoch_counter,
                            consent_root,
                            schema_hash,
                            records,
                            forced_revocations: forced_revocations.clone(),
                            require_consent_proofs: false,
                        };

                        println!(
                            "Proving RISC Zero STARK for {} (epoch {}, {} records, {} revocations)...",
                            u.union_id,
                            epoch_counter,
                            witness.records.len(),
                            witness.forced_revocations.len()
                        );
                        let exported =
                            match prove_witness(&witness, false, worker_secret.as_deref(), false) {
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
                            Ok(r) => {
                                let preview = if exported.stark_receipt_hash.len() >= 18 {
                                    &exported.stark_receipt_hash[..18]
                                } else {
                                    &exported.stark_receipt_hash
                                };
                                println!(
                                    "Published RISC Zero STARK receipt for {} -> HTTP {} (starkHash={})",
                                    u.union_id,
                                    r.status(),
                                    preview
                                );
                            }
                            Err(e) => {
                                eprintln!("Failed publishing STARK receipt for {}: {}", u.union_id, e)
                            }
                        }
                    }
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
        if let Err(e) = run_railway_daemon(&args) {
            eprintln!("Daemon error: {}", e);
            std::process::exit(1);
        }
        return;
    }

    let use_groth16 = args.iter().any(|a| a == "--groth16");
    let allow_dev_receipts = args.iter().any(|a| a == "--allow-dev-receipts");
    let positional: Vec<&str> = args[1..]
        .iter()
        .filter(|a| !a.starts_with("--"))
        .map(|s| s.as_str())
        .collect();

    if positional.len() < 2 {
        eprintln!("Usage:");
        eprintln!("  ftdp-risc0-prover --daemon --records-file <records.json>                          (Railway STARK worker; or FTDP_ZK_RECORDS_JSON)");
        eprintln!("  ftdp-risc0-prover --daemon --allow-dev-synthetic-demo                             (Non-production smoke demo only)");
        eprintln!("  ftdp-risc0-prover <witness.json> <receipt.json> [--groth16] [--allow-dev-receipts] (Single-shot CLI prover)");
        std::process::exit(1);
    }

    let witness_json = match fs::read_to_string(positional[0]) {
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
    let worker_secret = env::var("FTDP_ZK_WORKER_SECRET").ok();

    let exported = match prove_witness(&witness, use_groth16, worker_secret.as_deref(), allow_dev_receipts) {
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
    if let Err(e) = fs::write(positional[1], serialized) {
        eprintln!("Failed to write exported receipt: {}", e);
        std::process::exit(1);
    }
    println!(
        "Proved & verified FTDP RISC Zero epoch receipt -> {} (mode: {}, imageId: {})",
        positional[1], exported.proof_mode, exported.image_id
    );
}
