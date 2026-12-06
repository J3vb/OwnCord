package config_test

import (
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

func TestValidateHostnameAndACMEDomain(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("a", 63) + "." + strings.Repeat("b", 63) + "." + strings.Repeat("c", 63) + "." + strings.Repeat("d", 62)
	tests := []struct {
		in       string
		hostname bool
		acme     bool
	}{
		{"chat.example.com", true, true},
		{"Chat.Example.COM", true, true},
		{"xn--bcher-kva.example", true, true},
		{"a-b.example", true, true},
		{"localhost", true, false}, // a single label is a hostname, but ACME needs a dotted name
		{"1.2.3.4", false, false},
		{"192.0.2.1", false, false},
		{"::1", false, false},
		{"", false, false},
		{"-bad.example.com", false, false},
		{"bad-.example.com", false, false},
		{"chat..example.com", false, false},
		{"chat.example.com.", false, false},
		{"*.example.com", false, false},
		{"chat_1.example.com", false, false},
		{"https://chat.example.com", false, false},
		{"chat.example.com:443", false, false},
		{"not a domain!", false, false},
		{strings.Repeat("a", 64) + ".example", false, false},
		{long, false, false},
		{long[:253], true, true},
	}
	for _, tt := range tests {
		if err := config.ValidateHostname(tt.in); (err == nil) != tt.hostname {
			t.Errorf("ValidateHostname(%q) = %v, want ok=%v", tt.in, err, tt.hostname)
		}
		if err := config.ValidateACMEDomain(tt.in); (err == nil) != tt.acme {
			t.Errorf("ValidateACMEDomain(%q) = %v, want ok=%v", tt.in, err, tt.acme)
		}
	}
}
