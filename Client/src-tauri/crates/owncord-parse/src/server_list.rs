//! The public server list, reduced to its typed rows. The renderer names the
//! address and checks each value again before it shows one.

use serde::{Deserialize, Serialize};

/// The list format this build reads.
const SCHEMA: u32 = 1;
/// A longer list is cut here.
const MAX_SERVERS: usize = 5000;

/// One listed server — `ListedServer` in
/// src/platform/contracts/externalContent.ts.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct ListedServer {
    pub host: String,
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub languages: Vec<String>,
    pub region: String,
    pub registration: String,
    pub icon_hash: String,
    pub cert_sha256: String,
    pub protocol_epoch: u32,
    pub status: String,
}

#[derive(Deserialize)]
struct Document {
    schema: u32,
    servers: Vec<serde_json::Value>,
}

/// The rows of `body`, or `None` when it is not a list of this format. A row
/// with a missing or mistyped field is left out; the others still count.
pub fn parse(body: &[u8]) -> Option<Vec<ListedServer>> {
    let document: Document = serde_json::from_slice(body).ok()?;
    if document.schema != SCHEMA {
        return None;
    }
    let rows = document.servers.into_iter().take(MAX_SERVERS);
    Some(
        rows.filter_map(|row| serde_json::from_value(row).ok())
            .collect(),
    )
}
