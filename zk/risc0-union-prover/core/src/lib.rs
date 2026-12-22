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

fn is_hex32(s: &str) -> bool {
    s.starts_with("0x") && s.len() == 66 && s[2..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Canonical length-prefixed SHA-256 root over sorted unique lowercase identifiers.
/// Matches `computeCanonicalRevocationSetRoot` in `node/src/agentic/forceRevoke.ts` byte-for-byte.
pub fn compute_canonical_revocation_root(entries: &BTreeSet<String>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"ftdp:revocations:v2\0");
    if entries.is_empty() {
        hasher.update(b"EMPTY");
    } else {
        for item in entries {
            let bytes = item.as_bytes();
            hasher.update((bytes.len() as u32).to_be_bytes());
            hasher.update(bytes);
        }
    }
    to_hex_prefixed(&hasher.finalize())
}

/// Canonical length-prefixed SHA-256 root over sorted `(contributor_id, weight)` pairs.
/// Matches `computeCanonicalShareWeightsRoot` in `node/src/agentic/forceRevoke.ts` byte-for-byte.
pub fn compute_canonical_share_weights_root(shares: &BTreeMap<String, u64>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"ftdp:shares:v2\0");
    if shares.is_empty() {
        hasher.update(b"EMPTY");
    } else {
        for (contributor, &weight) in shares {
            let id_bytes = contributor.as_bytes();
            hasher.update((id_bytes.len() as u32).to_be_bytes());
            hasher.update(id_bytes);
            hasher.update(weight.to_be_bytes());
        }
    }
    to_hex_prefixed(&hasher.finalize())
}

const MAX_RECORD_WEIGHT: u64 = 1_000_000;

/// Deterministically verifies zero-PII invariants and computes per-contributor USDC share weights.
/// Executed inside the RISC Zero zkVM guest so any PII violation or tampered split cannot produce a valid proof.
pub fn verify_and_aggregate_epoch(witness: &UnionEpochWitness) -> Result<UnionEpochJournal, &'static str> {
    if witness.union_id.trim().is_empty() || witness.union_id.trim() != witness.union_id {
        return Err("union_id must be non-empty and trimmed");
    }
    if !is_hex32(&witness.consent_root) {
        return Err("consent_root must be a valid 32-byte 0x-prefixed hex hash");
    }
    if !is_hex32(&witness.schema_hash) {
        return Err("schema_hash must be a valid 32-byte 0x-prefixed hex hash");
    }

    // Build sorted set of forced revocation hashes (enforcing Solana L1 consent escape hatch inside zkVM)
    let mut revoked_set: BTreeSet<String> = BTreeSet::new();
    for rev in &witness.forced_revocations {
        let norm = rev.trim().to_ascii_lowercase();
        if !norm.is_empty() {
            revoked_set.insert(norm);
        }
    }
    let revocation_root = compute_canonical_revocation_root(&revoked_set);

    let mut seen_record_ids: BTreeSet<String> = BTreeSet::new();
    let mut contributor_shares: BTreeMap<String, u64> = BTreeMap::new();
    let mut total_share_units: u64 = 0;
    let mut included_records: u64 = 0;
    let mut revoked_excluded_count: u64 = 0;

    for rec in &witness.records {
        // Hard zero-PII, deduplication & explicit consent invariants enforced inside zkVM circuit
        if rec.pii_fields != 0 {
            return Err("pii_forbidden: non-zero pii_fields rejected inside zkVM");
        }
        if !rec.consent_granted {
            return Err("consent_required: unconsented record rejected inside zkVM");
        }
        if rec.record_id.trim().is_empty() || !seen_record_ids.insert(rec.record_id.trim().into()) {
            return Err("duplicate_record_id: record_id must be non-empty and unique per epoch");
        }
        if rec.contributor_id.trim().is_empty() || rec.contributor_id.trim() != rec.contributor_id {
            return Err("invalid_contributor_id: contributor_id must be non-empty and trimmed");
        }
        if !is_hex32(&rec.uid_hash) {
            return Err("invalid_uid_hash: must be valid 32-byte 0x-prefixed salted SHA-256 hash");
        }
        if rec.topic.contains('@') || rec.topic.contains("http") || rec.topic.contains('?') {
            return Err("pii_forbidden: topic contains raw email or URL");
        }
        if rec.weight > MAX_RECORD_WEIGHT {
            return Err("invalid_weight: record weight exceeds per-record safety cap");
        }

        // Exclude any user or contributor present in forced_revocations
        let uid_lower = rec.uid_hash.trim().to_ascii_lowercase();
        let contrib_lower = rec.contributor_id.trim().to_ascii_lowercase();
        if revoked_set.contains(&uid_lower) || revoked_set.contains(&contrib_lower) {
            revoked_excluded_count = revoked_excluded_count
                .checked_add(1)
                .ok_or("overflow: revoked_excluded_count overflow")?;
            continue;
        }

        let units = rec
            .weight
            .max(1)
            .checked_mul(100)
            .ok_or("overflow: record share units overflow")?;
        let entry = contributor_shares.entry(rec.contributor_id.clone()).or_insert(0);
        *entry = entry.checked_add(units).ok_or("overflow: contributor share overflow")?;
        total_share_units = total_share_units
            .checked_add(units)
            .ok_or("overflow: total share units overflow")?;
        included_records = included_records
            .checked_add(1)
            .ok_or("overflow: included_records overflow")?;
    }

    let share_weights_root = compute_canonical_share_weights_root(&contributor_shares);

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

    #[test]
    fn rejects_duplicate_record_ids_and_invalid_hex_and_weight_overflow() {
        let mut dup = sample_witness(0);
        dup.records[1].record_id = dup.records[0].record_id.clone();
        assert_eq!(verify_and_aggregate_epoch(&dup).unwrap_err(), "duplicate_record_id: record_id must be non-empty and unique per epoch");

        let mut bad_hex = sample_witness(0);
        bad_hex.consent_root = format!("0x{}", "zz".repeat(32));
        assert!(verify_and_aggregate_epoch(&bad_hex).unwrap_err().contains("consent_root"));

        let mut bad_weight = sample_witness(0);
        bad_weight.records[0].weight = MAX_RECORD_WEIGHT + 1;
        assert!(verify_and_aggregate_epoch(&bad_weight).unwrap_err().contains("invalid_weight"));

        let mut bad_contrib = sample_witness(0);
        bad_contrib.records[0].contributor_id = String::from(" padded ");
        assert!(verify_and_aggregate_epoch(&bad_contrib).unwrap_err().contains("invalid_contributor_id"));
    }

    #[test]
    fn canonical_v2_roots_are_delimiter_collision_resistant() {
        let mut s1 = BTreeSet::new();
        s1.insert(String::from("a|b"));
        s1.insert(String::from("c"));
        let mut s2 = BTreeSet::new();
        s2.insert(String::from("a"));
        s2.insert(String::from("b|c"));
        assert_ne!(compute_canonical_revocation_root(&s1), compute_canonical_revocation_root(&s2));

        let mut m1 = BTreeMap::new();
        m1.insert(String::from("pub:a"), 100u64);
        m1.insert(String::from("pub:b"), 200u64);
        let r1 = compute_canonical_share_weights_root(&m1);
        assert!(r1.starts_with("0x"));
        assert_eq!(r1.len(), 66);
    }
}
