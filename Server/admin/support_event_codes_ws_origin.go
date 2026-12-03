package admin

// The chat WebSocket's origin refusal. It lives beside support_event_codes.go
// because that table is at the file-size ceiling; init folds it in.
func init() {
	supportEventCodes["ws upgrade refused: origin not allowed"] = "ws_origin_rejected"
}
