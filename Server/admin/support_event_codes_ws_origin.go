package admin

// The chat WebSocket's origin log messages. They live beside
// support_event_codes.go because that table is at the file-size ceiling; init
// folds them in.
func init() {
	supportEventCodes["ws upgrade refused: origin not allowed"] = "ws_origin_rejected"
	supportEventCodes[`ws: allowed_origins entry is not a literal origin and matches nothing (list each full scheme://host[:port] origin, or "*")`] = "ws_allowed_origins_entry_unmatchable"
}
