package admin

// support_event_codes_bind_address.go — the event codes for the start-up
// warnings about a loopback server.bind_address. Split out of
// support_event_codes.go so that file stays under the file-size limit; merged
// into the same table at init so the canary test and supportEvents see one map.

import "maps"

func init() {
	maps.Copy(supportEventCodes, map[string]string{
		"server.bind_address is a loopback address inside a container: published ports cannot reach the server; leave it empty in Docker":                          "bind_address_loopback_in_container",
		"server.bind_address is a loopback address with tls.mode acme: Let's Encrypt cannot reach the port-80 challenge unless something on this host forwards it": "bind_address_loopback_with_acme",
	})
}
