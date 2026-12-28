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
    /// Canonical lowercase revocation tuples matching `node/src/agentic/forceRevoke.ts`:
    /// `"<union_id>:<user_pubkey_hash>:<consent_hash>"` (where `union_id` may be `"*"` for global revoke,
    /// and both hashes are 32-byte `0x`-prefixed hex strings).
    #[serde(default)]
    pub forced_revocations: Vec<String>,
}

/// Public journal committed by the RISC Zero zkVM guest and verified by ftdp-node + Browser Light Nodes.
///
/// # Schema Parity with `ftdp-node`
/// - `revocationRoot` matches `computeConsentRevocationRoot` / `computeCanonicalRevocationSetRoot` in
///   `node/src/agentic/forceRevoke.ts` byte-for-byte over canonical `<union_id>:<user_pubkey_hash>:<consent_hash>`
///   tuples (trimmed, ASCII lowercased, domain `"ftdp:revocations:v2\0"`).
/// - `shareWeightsRoot` matches `computeCanonicalShareWeightsRoot` in `node/src/agentic/forceRevoke.ts`
///   byte-for-byte over sorted `(contributor_id, weight)` pairs (domain `"ftdp:shares:v2\0"`).
/// - `recordsRoot` is recomputed inside the zkVM guest over all input `witness.records` sorted by
///   `record_id` (domain `"ftdp:records:v1\0"`), binding the exact record batch proven by the STARK.
/// - Note: `node/src/agentic/passport.ts`'s `computeLiveUnionJournal` uses aggregate field names
///   (`consentRevocationRoot`, `signalCount`); verifiers checking a RISC Zero receipt MUST derive the
///   `ReceiptClaim` digest directly from this serialized `UnionEpochJournal` (`journalHex`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnionEpochJournal {
    pub version: String,
    pub union_id: String,
    pub epoch_id: u64,
    pub consent_root: String,
    pub schema_hash: String,
    pub records_root: String,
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

/// Formats a canonical lowercase revocation tuple matching `computeConsentRevocationRoot`
/// in `node/src/agentic/forceRevoke.ts` byte-for-byte.
pub fn format_revocation_tuple(
    union_id: &str,
    user_pubkey_hash: &str,
    consent_hash: &str,
) -> String {
    format!(
        "{}:{}:{}",
        union_id.trim().to_ascii_lowercase(),
        user_pubkey_hash.trim().to_ascii_lowercase(),
        consent_hash.trim().to_ascii_lowercase()
    )
}

/// Parses and normalizes a canonical `<union_id>:<user_pubkey_hash>:<consent_hash>` revocation tuple.
fn parse_revocation_tuple(raw: &str) -> Result<(String, String, String), &'static str> {
    let norm = raw.trim().to_ascii_lowercase();
    let mut parts = norm.split(':');
    let union_part = parts.next().unwrap_or("");
    let pubkey_hash = parts.next().unwrap_or("");
    let consent_hash = parts.next().unwrap_or("");
    if parts.next().is_some()
        || union_part.is_empty()
        || !is_hex32(pubkey_hash)
        || !is_hex32(consent_hash)
    {
        return Err(
            "invalid_revocation_entry: expected union_id:user_pubkey_hash:consent_hash with 32-byte hex hashes",
        );
    }
    Ok((
        String::from(union_part),
        String::from(pubkey_hash),
        String::from(consent_hash),
    ))
}

/// Detects dotted IPv4 literals (e.g. `192.168.1.1`) inside a lowercase string.
fn contains_ipv4(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let mut octets = 0u8;
            let mut pos = i;
            loop {
                let start = pos;
                let mut val: u16 = 0;
                while pos < bytes.len() && bytes[pos].is_ascii_digit() {
                    if pos - start >= 3 {
                        val = 999;
                        break;
                    }
                    val = val * 10 + (bytes[pos] - b'0') as u16;
                    pos += 1;
                }
                if pos == start || val > 255 {
                    break;
                }
                octets += 1;
                if octets == 4 {
                    return true;
                }
                if pos < bytes.len() && bytes[pos] == b'.' {
                    pos += 1;
                } else {
                    break;
                }
            }
        }
        i += 1;
    }
    false
}

/// Detects dotted domain-like substrings (e.g. `example.com`) inside a lowercase string.
fn contains_domain(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'.' && idx > 0 && idx + 1 < bytes.len() {
            let prev = bytes[idx - 1];
            let next = bytes[idx + 1];
            if prev.is_ascii_alphanumeric() && next.is_ascii_alphabetic() {
                return true;
            }
        }
    }
    false
}

/// Detects IPv6 literals (e.g. `2001:db8::1`, `::1`, `::ffff:192.0.2.1`) inside a lowercase string.
fn contains_ipv6(lower: &str) -> bool {
    if lower.contains("::") {
        return true;
    }
    let mut colon_hex_groups = 0usize;
    for part in lower.split(':') {
        if !part.is_empty() && part.len() <= 4 && part.bytes().all(|b| b.is_ascii_hexdigit()) {
            colon_hex_groups += 1;
            if colon_hex_groups >= 3 {
                return true;
            }
        } else {
            colon_hex_groups = 0;
        }
    }
    false
}

/// Detects common PII/URL markers (case-insensitive) across slugs and identifiers.
fn contains_pii_or_url_marker(lower: &str) -> bool {
    lower.contains('@')
        || lower.contains('?')
        || lower.contains('%')
        || lower.contains("%40")
        || lower.contains("%3f")
        || lower.contains("http")
        || lower.contains("ftp:")
        || lower.contains("www")
        || contains_ipv4(lower)
        || contains_ipv6(lower)
}

/// Enforces strict lowercase ASCII slug format (`^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$`)
/// plus explicit case-insensitive rejection of `http`, `ftp:`, `www`, `@`, `?`, `%`, `%40`, `%3f`,
/// IPv4/IPv6 addresses, and domain names.
pub fn is_valid_topic_slug(topic: &str) -> bool {
    let bytes = topic.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    let lower = topic.to_ascii_lowercase();
    if contains_pii_or_url_marker(&lower) || lower.contains(':') || contains_domain(&lower) {
        return false;
    }
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit())
        || !(last.is_ascii_lowercase() || last.is_ascii_digit())
    {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// Enforces strict numeric consent bitmask format for `flags` (decimal bigint or `0x` hex, never free text).
pub fn is_valid_flags(flags: &str) -> bool {
    let bytes = flags.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    if let Some(hex) = flags.strip_prefix("0x").or_else(|| flags.strip_prefix("0X")) {
        return !hex.is_empty() && hex.len() <= 64 && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    bytes.len() <= 78 && bytes.iter().all(|b| b.is_ascii_digit())
}

/// Enforces strict zero-PII identifier format for `union_id` (`^[a-z0-9](?:[a-z0-9_-]{0,94}[a-z0-9])?$`).
pub fn is_valid_union_id(union_id: &str) -> bool {
    let bytes = union_id.as_bytes();
    if bytes.is_empty() || bytes.len() > 96 || union_id.trim() != union_id {
        return false;
    }
    let lower = union_id.to_ascii_lowercase();
    if contains_pii_or_url_marker(&lower) || lower.contains(':') || contains_domain(&lower) {
        return false;
    }
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit())
        || !(last.is_ascii_lowercase() || last.is_ascii_digit())
    {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// Enforces strict zero-PII pseudonymous `contributor_id` (e.g. `passport:<hex>`, `b2b-node:<hex>`,
/// or opaque publisher slug — rejects emails, URLs, domains, IPs, spaces, and percent-encoding).
pub fn is_valid_contributor_id(contributor_id: &str) -> bool {
    let bytes = contributor_id.as_bytes();
    if bytes.is_empty() || bytes.len() > 96 || contributor_id.trim() != contributor_id {
        return false;
    }
    let lower = contributor_id.to_ascii_lowercase();
    if contains_pii_or_url_marker(&lower) || contains_domain(&lower) {
        return false;
    }
    if lower.matches(':').count() > 1 {
        return false;
    }
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit())
        || !(last.is_ascii_lowercase() || last.is_ascii_digit())
    {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_' || b == b':')
}

/// Canonical length-prefixed SHA-256 root over sorted unique lowercase revocation tuples.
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

/// Canonical length-prefixed SHA-256 commitment over all epoch witness records sorted by `record_id`.
/// Computed directly inside the RISC Zero zkVM guest and bound into `UnionEpochJournal.records_root`.
pub fn compute_canonical_records_root(records: &[ConsentedZeroPiiRecord]) -> String {
    let mut sorted: Vec<&ConsentedZeroPiiRecord> = records.iter().collect();
    sorted.sort_by(|a, b| a.record_id.trim().cmp(b.record_id.trim()));

    let mut hasher = Sha256::new();
    hasher.update(b"ftdp:records:v1\0");
    if sorted.is_empty() {
        hasher.update(b"EMPTY");
    } else {
        for rec in sorted {
            let id_bytes = rec.record_id.trim().as_bytes();
            hasher.update((id_bytes.len() as u32).to_be_bytes());
            hasher.update(id_bytes);

            let uid_lower = rec.uid_hash.trim().to_ascii_lowercase();
            let uid_bytes = uid_lower.as_bytes();
            hasher.update((uid_bytes.len() as u32).to_be_bytes());
            hasher.update(uid_bytes);

            let contrib_bytes = rec.contributor_id.trim().as_bytes();
            hasher.update((contrib_bytes.len() as u32).to_be_bytes());
            hasher.update(contrib_bytes);

            let topic_bytes = rec.topic.as_bytes();
            hasher.update((topic_bytes.len() as u32).to_be_bytes());
            hasher.update(topic_bytes);

            let flags_bytes = rec.flags.as_bytes();
            hasher.update((flags_bytes.len() as u32).to_be_bytes());
            hasher.update(flags_bytes);

            hasher.update([u8::from(rec.consent_granted)]);
            hasher.update(rec.pii_fields.to_be_bytes());
            hasher.update(rec.weight.to_be_bytes());
        }
    }
    to_hex_prefixed(&hasher.finalize())
}

const MAX_RECORD_WEIGHT: u64 = 1_000_000;

/// Deterministically verifies zero-PII invariants and computes per-contributor USDC share weights.
/// Executed inside the RISC Zero zkVM guest so any PII violation or tampered split cannot produce a valid proof.
pub fn verify_and_aggregate_epoch(witness: &UnionEpochWitness) -> Result<UnionEpochJournal, &'static str> {
    if !is_valid_union_id(&witness.union_id) {
        return Err("invalid_union_id: union_id must be a strict lowercase ASCII slug without PII, URL, domain, or IP");
    }
    if !is_hex32(&witness.consent_root) {
        return Err("consent_root must be a valid 32-byte 0x-prefixed hex hash");
    }
    if !is_hex32(&witness.schema_hash) {
        return Err("schema_hash must be a valid 32-byte 0x-prefixed hex hash");
    }

    let witness_union_lower = witness.union_id.to_ascii_lowercase();

    // Build sorted canonical revocation tuple set (matching node/src/agentic/forceRevoke.ts byte-for-byte)
    // and union-scoped identity exclusion set enforcing the Solana L1 consent escape hatch inside the zkVM.
    let mut revoked_tuples: BTreeSet<String> = BTreeSet::new();
    let mut revoked_identities: BTreeSet<String> = BTreeSet::new();
    for rev in &witness.forced_revocations {
        if rev.trim().is_empty() {
            continue;
        }
        let (rev_union, rev_pubkey_hash, rev_consent_hash) = parse_revocation_tuple(rev)?;
        let canonical_tuple = format_revocation_tuple(&rev_union, &rev_pubkey_hash, &rev_consent_hash);
        revoked_tuples.insert(canonical_tuple);
        if rev_union == "*" || rev_union == witness_union_lower {
            revoked_identities.insert(rev_pubkey_hash);
            revoked_identities.insert(rev_consent_hash);
        }
    }
    let revocation_root = compute_canonical_revocation_root(&revoked_tuples);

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
        let rec_id_trimmed = rec.record_id.trim();
        if rec_id_trimmed.is_empty()
            || rec_id_trimmed != rec.record_id
            || !seen_record_ids.insert(String::from(rec_id_trimmed))
        {
            return Err("duplicate_record_id: record_id must be non-empty, trimmed, and unique per epoch");
        }
        if !is_valid_contributor_id(&rec.contributor_id) {
            return Err("invalid_contributor_id: contributor_id must be a pseudonymous lowercase identifier without PII, URL, domain, or IP");
        }
        if !is_valid_flags(&rec.flags) {
            return Err("pii_forbidden: flags must be a numeric consent bitmask without PII or free text");
        }
        if !is_hex32(&rec.uid_hash) {
            return Err("invalid_uid_hash: must be valid 32-byte 0x-prefixed salted SHA-256 hash");
        }
        if !is_valid_topic_slug(&rec.topic) {
            return Err(
                "pii_forbidden: topic must be a strict lowercase ASCII slug without PII, URL, domain, or IP",
            );
        }
        if rec.weight == 0 || rec.weight > MAX_RECORD_WEIGHT {
            return Err("invalid_weight: record weight must be in 1..=MAX_RECORD_WEIGHT");
        }

        // Exclude any user or contributor matching a union-scoped or wildcard ("*") forced revocation
        let uid_lower = rec.uid_hash.trim().to_ascii_lowercase();
        let contrib_lower = rec.contributor_id.trim().to_ascii_lowercase();
        if revoked_identities.contains(&uid_lower) || revoked_identities.contains(&contrib_lower) {
            revoked_excluded_count = revoked_excluded_count
                .checked_add(1)
                .ok_or("overflow: revoked_excluded_count overflow")?;
            continue;
        }

        let units = rec
            .weight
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

    let records_root = compute_canonical_records_root(&witness.records);
    let share_weights_root = compute_canonical_share_weights_root(&contributor_shares);

    Ok(UnionEpochJournal {
        version: String::from("FTDP_RISC0_V1"),
        union_id: witness.union_id.clone(),
        epoch_id: witness.epoch_id,
        consent_root: witness.consent_root.to_ascii_lowercase(),
        schema_hash: witness.schema_hash.to_ascii_lowercase(),
        records_root,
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
                    contributor_id: String::from("b2b-node:0123456789abcdef"),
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
    fn proves_zero_pii_aggregation_deterministically_with_records_root() {
        let w = sample_witness(0);
        let j = verify_and_aggregate_epoch(&w).expect("clean epoch must pass");
        assert_eq!(j.version, "FTDP_RISC0_V1");
        assert_eq!(j.pii_fields, 0);
        assert_eq!(j.total_records, 2);
        assert_eq!(j.revoked_excluded_count, 0);
        assert_eq!(j.contributor_count, 2);
        assert_eq!(j.total_share_units, 300);
        assert!(is_hex32(&j.records_root));
        assert!(is_hex32(&j.share_weights_root));
        assert!(is_hex32(&j.revocation_root));

        // Order-independent deterministic records_root
        let mut reversed = w.clone();
        reversed.records.reverse();
        let j_rev = verify_and_aggregate_epoch(&reversed).expect("reversed order must pass");
        assert_eq!(j.records_root, j_rev.records_root);
        assert_eq!(j.share_weights_root, j_rev.share_weights_root);

        // Mutating any record field changes records_root
        let mut modified = w;
        modified.records[0].topic = String::from("ai_training");
        let j_mod = verify_and_aggregate_epoch(&modified).expect("modified topic must pass");
        assert_ne!(j.records_root, j_mod.records_root);
    }

    #[test]
    fn normalizes_revocation_tuples_and_scopes_exclusions() {
        let pk_hash = format!("0x{}", "22".repeat(32));
        let consent_hash = format!("0x{}", "99".repeat(32));
        let other_pk_hash = format!("0x{}", "11".repeat(32));
        let other_consent_hash = format!("0x{}", "88".repeat(32));

        let mut w = sample_witness(0);
        // Uppercase union_id & hex must normalize to lowercase matching node's forceRevoke.ts
        w.forced_revocations = vec![
            format_revocation_tuple(
                "DU_AI_TRAINING_VERIFIED",
                &pk_hash.to_ascii_uppercase(),
                &consent_hash.to_ascii_uppercase(),
            ),
            // Different union must stay in global revocation_root but NOT exclude r1 in this union
            format_revocation_tuple("other_union", &other_pk_hash, &other_consent_hash),
        ];
        let j = verify_and_aggregate_epoch(&w).expect("revoked tuple exclusion must pass");
        assert_eq!(j.revoked_excluded_count, 1);
        assert_eq!(j.total_records, 1);
        assert_eq!(j.contributor_count, 1);
        assert_eq!(j.total_share_units, 100);

        let mut expected_set = BTreeSet::new();
        expected_set.insert(format!(
            "du_ai_training_verified:{}:{}",
            pk_hash, consent_hash
        ));
        expected_set.insert(format!("other_union:{}:{}", other_pk_hash, other_consent_hash));
        assert_eq!(j.revocation_root, compute_canonical_revocation_root(&expected_set));

        // Wildcard "*" revocation excludes matching user in any union
        let mut wild = sample_witness(0);
        wild.forced_revocations = vec![format_revocation_tuple("*", &pk_hash, &consent_hash)];
        let j_wild = verify_and_aggregate_epoch(&wild).expect("wildcard revocation must pass");
        assert_eq!(j_wild.revoked_excluded_count, 1);
        assert_eq!(j_wild.total_records, 1);

        // Malformed revocation entry (raw hash without union_id:pubkey_hash:consent_hash) rejected
        let mut bad = sample_witness(0);
        bad.forced_revocations = vec![pk_hash];
        assert!(verify_and_aggregate_epoch(&bad)
            .unwrap_err()
            .contains("invalid_revocation_entry"));
    }

    #[test]
    fn rejects_non_zero_pii_and_strict_topic_violations() {
        assert!(verify_and_aggregate_epoch(&sample_witness(1))
            .unwrap_err()
            .contains("pii_forbidden"));

        let bad_topics = [
            "",
            "-leading",
            "trailing-",
            "_leading",
            "trailing_",
            "Uppercase",
            "has space",
            "user@example.com",
            "HTTP://evil.example",
            "https-topic",
            "query?token=1",
            "192.168.1.1",
            "2001:db8::1",
            "::1",
            "www-example",
            "ftp:example",
            "user%40example",
            "query%3ftoken",
            "example.com",
            "path/seg",
        ];
        for topic in bad_topics {
            let mut w = sample_witness(0);
            w.records[0].topic = String::from(topic);
            assert!(
                verify_and_aggregate_epoch(&w).is_err(),
                "expected topic {:?} to be rejected",
                topic
            );
        }

        let good_topics = ["a", "clean-energy", "ai_training", "aggregated-zero-pii-cohort", "topic123"];
        for topic in good_topics {
            assert!(is_valid_topic_slug(topic), "expected topic {:?} to be valid", topic);
        }

        // flags, contributor_id, and union_id zero-PII enforcement
        for bad_flags in ["", "alice@example.com", "true", "11 0", "0xzz"] {
            let mut w = sample_witness(0);
            w.records[0].flags = String::from(bad_flags);
            assert!(verify_and_aggregate_epoch(&w).is_err(), "expected flags {:?} to be rejected", bad_flags);
        }
        assert!(is_valid_flags("11") && is_valid_flags("255") && is_valid_flags("0x0f"));

        for bad_contrib in ["", "topnews.org", "alice@example.com", "2001:db8::1", " padded ", "a:b:c"] {
            let mut w = sample_witness(0);
            w.records[0].contributor_id = String::from(bad_contrib);
            assert!(verify_and_aggregate_epoch(&w).is_err(), "expected contributor_id {:?} to be rejected", bad_contrib);
        }
        assert!(is_valid_contributor_id("passport:abcd1234") && is_valid_contributor_id("b2b-node:0123456789abcdef"));

        for bad_union in ["", "union.com", "alice@example.com", "UnionUpper", "http-union", "2001:db8::1"] {
            let mut w = sample_witness(0);
            w.union_id = String::from(bad_union);
            assert!(verify_and_aggregate_epoch(&w).is_err(), "expected union_id {:?} to be rejected", bad_union);
        }
        assert!(is_valid_union_id("du_ai_training_verified"));
    }

    #[test]
    fn rejects_zero_weight_duplicate_record_ids_and_invalid_hex() {
        let mut zero_weight = sample_witness(0);
        zero_weight.records[0].weight = 0;
        assert!(verify_and_aggregate_epoch(&zero_weight)
            .unwrap_err()
            .contains("invalid_weight"));

        let mut dup = sample_witness(0);
        dup.records[1].record_id = dup.records[0].record_id.clone();
        assert_eq!(
            verify_and_aggregate_epoch(&dup).unwrap_err(),
            "duplicate_record_id: record_id must be non-empty, trimmed, and unique per epoch"
        );

        let mut padded_id = sample_witness(0);
        padded_id.records[0].record_id = String::from(" r1 ");
        assert!(verify_and_aggregate_epoch(&padded_id)
            .unwrap_err()
            .contains("duplicate_record_id"));

        let mut bad_hex = sample_witness(0);
        bad_hex.consent_root = format!("0x{}", "zz".repeat(32));
        assert!(verify_and_aggregate_epoch(&bad_hex)
            .unwrap_err()
            .contains("consent_root"));

        let mut bad_weight = sample_witness(0);
        bad_weight.records[0].weight = MAX_RECORD_WEIGHT + 1;
        assert!(verify_and_aggregate_epoch(&bad_weight)
            .unwrap_err()
            .contains("invalid_weight"));

        let mut bad_contrib = sample_witness(0);
        bad_contrib.records[0].contributor_id = String::from(" padded ");
        assert!(verify_and_aggregate_epoch(&bad_contrib)
            .unwrap_err()
            .contains("invalid_contributor_id"));
    }

    #[test]
    fn canonical_v2_roots_are_delimiter_collision_resistant() {
        let mut s1 = BTreeSet::new();
        s1.insert(String::from("a|b"));
        s1.insert(String::from("c"));
        let mut s2 = BTreeSet::new();
        s2.insert(String::from("a"));
        s2.insert(String::from("b|c"));
        assert_ne!(
            compute_canonical_revocation_root(&s1),
            compute_canonical_revocation_root(&s2)
        );

        let mut m1 = BTreeMap::new();
        m1.insert(String::from("pub:a"), 100u64);
        m1.insert(String::from("pub:b"), 200u64);
        let r1 = compute_canonical_share_weights_root(&m1);
        assert!(is_hex32(&r1));
    }
}
