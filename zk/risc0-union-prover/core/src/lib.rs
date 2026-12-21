#![no_std]
extern crate alloc;

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Single anonymized behavioral record passed as private input into the RISC Zero zkVM guest.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConsentedZeroPiiRecord {
    pub record_id: String,
    pub uid_hash: String,
    pub contributor_id: String,
    pub topic: String,
    pub flags: String,
    pub consent_granted: bool,
    pub pii_fields: u32,
    pub weight: u64,
}

/// Private witness supplied by ftdp-node for one Data Union epoch proof.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UnionEpochWitness {
    pub union_id: String,
    pub epoch_id: u64,
    pub consent_root: String,
    pub schema_hash: String,
    pub records: Vec<ConsentedZeroPiiRecord>,
    /// Lowercase hashed identities / contributor IDs revoked via Solana L1 Force-Revoke escape hatch.
    #[serde(default)]
    pub forced_revocations: Vec<String>,
}

/// Public journal committed by the RISC Zero zkVM guest and verified by ftdp-node + Browser Light Nodes.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnionEpochJournal {
    pub version: String,
    pub union_id: String,
    pub epoch_id: u64,
    pub consent_root: String,
    pub schema_hash: String,
    pub share_weights_root: String,
    pub revocation_root: String,
    pub revoked_excluded_count: u64,
    pub total_records: u64,
    pub contributor_count: u64,
    pub total_share_units: u64,
    pub pii_fields: u32,
}

fn to_hex_prefixed(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(2 + bytes.len() * 2);
    out.push_str("0x");
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Deterministically verifies zero-PII invariants and computes per-contributor USDC share weights.
/// Executed inside the RISC Zero zkVM guest so any PII violation or tampered split cannot produce a valid proof.
pub fn verify_and_aggregate_epoch(witness: &UnionEpochWitness) -> Result<UnionEpochJournal, &'static str> {
    if witness.union_id.is_empty() {
        return Err("union_id must be non-empty");
    }
    if !witness.consent_root.starts_with("0x") || witness.consent_root.len() != 66 {
        return Err("consent_root must be a 32-byte 0x-prefixed hex hash");
    }
    if !witness.schema_hash.starts_with("0x") || witness.schema_hash.len() != 66 {
        return Err("schema_hash must be a 32-byte 0x-prefixed hex hash");
    }

    // Build sorted set of forced revocation hashes (enforcing Solana L1 consent escape hatch inside zkVM)
    let mut revoked_set: BTreeSet<String> = BTreeSet::new();
    for rev in &witness.forced_revocations {
        let norm = rev.trim().to_ascii_lowercase();
        if !norm.is_empty() {
            revoked_set.insert(norm);
        }
    }
    let mut rev_hasher = Sha256::new();
    rev_hasher.update(b"ftdp:risc0:revocations:v1:");
    for (idx, rev) in revoked_set.iter().enumerate() {
        if idx > 0 {
            rev_hasher.update(b"|");
        }
        rev_hasher.update(rev.as_bytes());
    }
    let revocation_root = to_hex_prefixed(&rev_hasher.finalize());

    let mut contributor_shares: BTreeMap<String, u64> = BTreeMap::new();
    let mut total_share_units: u64 = 0;
    let mut included_records: u64 = 0;
    let mut revoked_excluded_count: u64 = 0;

    for rec in &witness.records {
        // Hard zero-PII & explicit consent invariants enforced inside zkVM circuit
        if rec.pii_fields != 0 {
            return Err("pii_forbidden: non-zero pii_fields rejected inside zkVM");
        }
        if !rec.consent_granted {
            return Err("consent_required: unconsented record rejected inside zkVM");
        }
        if rec.uid_hash.len() != 66 || !rec.uid_hash.starts_with("0x") {
            return Err("invalid_uid_hash: must be salted SHA-256 hash");
        }
        if rec.topic.contains('@') || rec.topic.contains("http") || rec.topic.contains('?') {
            return Err("pii_forbidden: topic contains raw email or URL");
        }

        // Exclude any user or contributor present in forced_revocations
        let uid_lower = rec.uid_hash.trim().to_ascii_lowercase();
        let contrib_lower = rec.contributor_id.trim().to_ascii_lowercase();
        if revoked_set.contains(&uid_lower) || revoked_set.contains(&contrib_lower) {
            revoked_excluded_count = revoked_excluded_count.saturating_add(1);
            continue;
        }

        let units = rec.weight.max(1).saturating_mul(100);
        let entry = contributor_shares.entry(rec.contributor_id.clone()).or_insert(0);
        *entry = entry.saturating_add(units);
        total_share_units = total_share_units.saturating_add(units);
        included_records = included_records.saturating_add(1);
    }

    // Deterministic SHA-256 commitment over sorted (contributor_id, share_units) pairs
    let mut hasher = Sha256::new();
    hasher.update(b"ftdp:risc0:share-weights:v1:");
    hasher.update(witness.union_id.as_bytes());
    hasher.update(b":");
    hasher.update(witness.epoch_id.to_le_bytes());
    for (contributor, shares) in &contributor_shares {
        hasher.update(b"|");
        hasher.update(contributor.as_bytes());
        hasher.update(b"=");
        hasher.update(format!("{}", shares).as_bytes());
    }
    let share_weights_root = to_hex_prefixed(&hasher.finalize());

    Ok(UnionEpochJournal {
        version: String::from("FTDP_RISC0_V1"),
        union_id: witness.union_id.clone(),
        epoch_id: witness.epoch_id,
        consent_root: witness.consent_root.clone(),
        schema_hash: witness.schema_hash.clone(),
        share_weights_root,
        revocation_root,
        revoked_excluded_count,
        total_records: included_records,
        contributor_count: contributor_shares.len() as u64,
        total_share_units,
        pii_fields: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn sample_witness(pii_fields: u32) -> UnionEpochWitness {
        UnionEpochWitness {
            union_id: String::from("du_ai_training_verified"),
            epoch_id: 42,
            consent_root: format!("0x{}", "aa".repeat(32)),
            schema_hash: format!("0x{}", "bb".repeat(32)),
            records: vec![
                ConsentedZeroPiiRecord {
                    record_id: String::from("r1"),
                    uid_hash: format!("0x{}", "11".repeat(32)),
                    contributor_id: String::from("topnews.org"),
                    topic: String::from("clean-energy"),
                    flags: String::from("11"),
                    consent_granted: true,
                    pii_fields,
                    weight: 1,
                },
                ConsentedZeroPiiRecord {
                    record_id: String::from("r2"),
                    uid_hash: format!("0x{}", "22".repeat(32)),
                    contributor_id: String::from("passport:abcd1234"),
                    topic: String::from("running-shoes"),
                    flags: String::from("11"),
                    consent_granted: true,
                    pii_fields: 0,
                    weight: 2,
                },
            ],
            forced_revocations: vec![],
        }
    }

    #[test]
    fn proves_zero_pii_aggregation_deterministically() {
        let j = verify_and_aggregate_epoch(&sample_witness(0)).expect("clean epoch must pass");
        assert_eq!(j.version, "FTDP_RISC0_V1");
        assert_eq!(j.pii_fields, 0);
        assert_eq!(j.total_records, 2);
        assert_eq!(j.revoked_excluded_count, 0);
        assert_eq!(j.contributor_count, 2);
        assert_eq!(j.total_share_units, 300);
        assert!(j.share_weights_root.starts_with("0x"));
        assert_eq!(j.share_weights_root.len(), 66);
        assert!(j.revocation_root.starts_with("0x"));
        assert_eq!(j.revocation_root.len(), 66);
    }

    #[test]
    fn excludes_forced_revocations_from_epoch_journal() {
        let mut w = sample_witness(0);
        w.forced_revocations = vec![format!("0x{}", "22".repeat(32))];
        let j = verify_and_aggregate_epoch(&w).expect("revoked user exclusion must pass");
        assert_eq!(j.revoked_excluded_count, 1);
        assert_eq!(j.total_records, 1);
        assert_eq!(j.contributor_count, 1);
        assert_eq!(j.total_share_units, 100);
    }

    #[test]
    fn rejects_non_zero_pii_inside_zkvm() {
        let err = verify_and_aggregate_epoch(&sample_witness(1)).unwrap_err();
        assert!(err.contains("pii_forbidden"));
    }
}
