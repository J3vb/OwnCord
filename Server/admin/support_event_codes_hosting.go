package admin

// support_event_codes_hosting.go — the event codes for hosting warnings: a
// loopback server.bind_address at start-up and an overdue Let's Encrypt
// renewal. Split out of support_event_codes.go so that file stays under the
// file-size limit; merged into the same table at init so the canary test and
// supportEvents see one map.

import "maps"

func init() {
	maps.Copy(supportEventCodes, map[string]string{
		"server.bind_address is a loopback address inside a container: published ports cannot reach the server; leave it empty in Docker":                          "bind_address_loopback_in_container",
		"server.bind_address is a loopback address with tls.mode acme: Let's Encrypt cannot reach the port-80 challenge unless something on this host forwards it": "bind_address_loopback_with_acme",
		"Let's Encrypt certificate renewal is failing — the current certificate stays in use until it expires":                                                     "acme_renewal_failing",
	})
}
