//! Properties of reading the public server list, a file other people fill.

use owncord_parse::server_list::{parse, ListedServer};
use proptest::prelude::*;
use serde_json::{json, Value};

fn row() -> impl Strategy<Value = ListedServer> {
    (
        prop::collection::vec("\\PC{0,24}", 8),
        prop::collection::vec("\\PC{0,8}", 0..6),
        prop::collection::vec("[a-z]{2}", 0..4),
        any::<u32>(),
    )
        .prop_map(|(text, tags, languages, protocol_epoch)| ListedServer {
            host: text[0].clone(),
            name: text[1].clone(),
            description: text[2].clone(),
            tags,
            languages,
            region: text[3].clone(),
            registration: text[4].clone(),
            icon_hash: text[5].clone(),
            cert_sha256: text[6].clone(),
            protocol_epoch,
            status: text[7].clone(),
        })
}

fn not_a_row() -> impl Strategy<Value = Value> {
    prop_oneof![
        Just(Value::Null),
        any::<i64>().prop_map(Value::from),
        "\\PC{0,16}".prop_map(Value::String),
        Just(json!({ "host": "games.example" })),
        row().prop_map(|r| {
            let mut value = json!(r);
            value["tags"] = json!("gaming");
            value
        }),
    ]
}

fn list(rows: &[Value], schema: u32) -> Result<Vec<u8>, TestCaseError> {
    let document = json!({ "schema": schema, "generated_at": "", "servers": rows });
    serde_json::to_vec(&document).map_err(|e| TestCaseError::fail(e.to_string()))
}

proptest! {
    #[test]
    fn good_rows_survive_beside_damaged_ones(
        rows in prop::collection::vec(
            prop_oneof![
                row().prop_map(|r| (json!(r), Some(r))),
                not_a_row().prop_map(|v| (v, None)),
            ],
            0..12,
        ),
    ) {
        let (values, wanted): (Vec<_>, Vec<_>) = rows.into_iter().unzip();
        let wanted: Vec<_> = wanted.into_iter().flatten().collect();
        prop_assert_eq!(parse(&list(&values, 1)?), Some(wanted));
    }

    #[test]
    fn another_format_is_refused(schema in any::<u32>(), r in row()) {
        prop_assume!(schema != 1);
        prop_assert_eq!(parse(&list(&[json!(r)], schema)?), None);
    }

    #[test]
    fn a_cut_off_list_is_refused(r in row(), cut in any::<prop::sample::Index>()) {
        let bytes = list(&[json!(r)], 1)?;
        prop_assert_eq!(parse(&bytes[..cut.index(bytes.len())]), None);
    }

    #[test]
    fn any_bytes_are_read_without_a_panic(bytes in prop::collection::vec(any::<u8>(), 0..512)) {
        let _ = parse(&bytes);
    }
}

#[test]
fn a_very_long_list_is_cut() {
    let row = json!(ListedServer {
        host: "games.example".into(),
        name: "Game Night".into(),
        description: String::new(),
        tags: vec![],
        languages: vec![],
        region: String::new(),
        registration: "open".into(),
        icon_hash: String::new(),
        cert_sha256: String::new(),
        protocol_epoch: 2,
        status: "online".into(),
    });
    let document = json!({ "schema": 1, "servers": vec![row; 5001] });
    assert_eq!(
        parse(document.to_string().as_bytes()).map(|rows| rows.len()),
        Some(5000)
    );
}
