package admin

// The public Discovery page's log message; it lives beside support_event_codes.go because that table is at the
// file-size ceiling.
func init() {
	supportEventCodes["failed to read the discovery settings"] = "discovery_read_failed"
}
