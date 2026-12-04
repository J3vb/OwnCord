//! The shared host -> cert-store key vectors. The TypeScript side
//! (`normalizeHostForCertCompare`) reads the same file, so a drift between the
//! two implementations fails a test on whichever side moved.

use owncord_parse::pins::cert_store_key;
use serde_json::Value;

const VECTORS: &str = include_str!("cert_key_vectors.json");

#[test]
fn cert_store_key_matches_the_shared_vectors() {
    let vectors: Vec<Value> = serde_json::from_str(VECTORS).expect("vectors parse");
    assert!(vectors.len() >= 9);
    for v in vectors {
        let input = v["input"].as_str().expect("input");
        let key = v["key"].as_str().expect("key");
        assert_eq!(cert_store_key(input), key, "input {input}");
    }
}
