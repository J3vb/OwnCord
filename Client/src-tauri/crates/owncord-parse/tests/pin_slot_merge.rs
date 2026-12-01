//! The union of legacy identity pin slots read before their migration.

use owncord_parse::pins::{merge_identity_pin_slots, MAX_IDENTITY_PIN_LEN, MAX_PINS_PER_PEER};

/// A raw P-256 key's length in standard base64 (88 characters), distinct per `n`.
fn key(n: usize) -> String {
    format!("{n:0>86}==")
}

#[test]
fn no_slot_reads_as_unpinned() {
    assert_eq!(merge_identity_pin_slots(std::iter::empty()), None);
}

#[test]
fn one_slot_reads_back_unchanged() {
    assert_eq!(
        merge_identity_pin_slots(["KA==_-KB=="]).as_deref(),
        Some("KA==_-KB==")
    );
}

#[test]
fn slots_union_in_order_without_duplicates() {
    assert_eq!(
        merge_identity_pin_slots(["KA==_KB==", "KB==_KC==", "KD=="]).as_deref(),
        Some("KA==_KB==_KC==_KD==")
    );
}

#[test]
fn a_key_unacknowledged_in_any_slot_stays_unacknowledged() {
    assert_eq!(
        merge_identity_pin_slots(["KA==_KB==", "-KB=="]).as_deref(),
        Some("KA==_-KB==")
    );
}

#[test]
fn the_union_keeps_the_first_slots_keys_within_the_key_cap() {
    let first = (0..4).map(key).collect::<Vec<_>>().join("_");
    let second = (4..7).map(key).collect::<Vec<_>>().join("_");
    let merged = merge_identity_pin_slots([first.as_str(), second.as_str()]).unwrap_or_default();
    let keys: Vec<&str> = merged.split('_').collect();
    assert_eq!(keys.len(), MAX_PINS_PER_PEER);
    assert_eq!(keys, (0..5).map(key).collect::<Vec<_>>());
    assert!(merged.len() <= MAX_IDENTITY_PIN_LEN);
}

#[test]
fn every_key_flagged_still_fits_the_length_limit() {
    let first = (0..3)
        .map(|n| format!("-{}", key(n)))
        .collect::<Vec<_>>()
        .join("_");
    let second = (3..8)
        .map(|n| format!("-{}", key(n)))
        .collect::<Vec<_>>()
        .join("_");
    let merged = merge_identity_pin_slots([first.as_str(), second.as_str()]).unwrap_or_default();
    assert_eq!(merged.split('_').count(), MAX_PINS_PER_PEER);
    assert!(
        merged.len() <= MAX_IDENTITY_PIN_LEN,
        "{} characters",
        merged.len()
    );
}

#[test]
fn a_malformed_slot_is_skipped() {
    assert_eq!(
        merge_identity_pin_slots(["not a key!", "KA=="]).as_deref(),
        Some("KA==")
    );
}

#[test]
fn only_malformed_slots_read_back_as_stored() {
    assert_eq!(
        merge_identity_pin_slots(["not a key!", "also bad"]).as_deref(),
        Some("not a key!")
    );
}
