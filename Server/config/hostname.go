package config

import (
	"errors"
	"fmt"
	"net"
	"strings"
)

// ValidateHostname checks that s is a DNS hostname: at most 253 bytes of
// dot-separated RFC 1123 labels (1-63 ASCII letters, digits or hyphens, no
// hyphen at either end), with no scheme, port, path or wildcard. An IP
// literal is not a hostname. A single label such as "localhost" passes;
// ValidateACMEDomain is the stricter rule for a certificate name.
func ValidateHostname(s string) error {
	if s == "" {
		return errors.New("hostname is empty")
	}
	if len(s) > 253 {
		return errors.New("hostname too long")
	}
	if net.ParseIP(s) != nil {
		return errors.New("must be a hostname, not an IP address")
	}
	for label := range strings.SplitSeq(s, ".") {
		if !isHostLabel(label) {
			return fmt.Errorf("invalid hostname label %q: use 1-63 letters, digits or hyphens, not starting or ending with a hyphen", label)
		}
	}
	return nil
}

// ValidateACMEDomain checks a name ACME can issue a certificate for: a
// ValidateHostname hostname that is also fully qualified (at least one dot).
func ValidateACMEDomain(s string) error {
	if err := ValidateHostname(s); err != nil {
		return err
	}
	if !strings.Contains(s, ".") {
		return errors.New("must be a fully qualified domain name (e.g. chat.example.com)")
	}
	return nil
}

func isHostLabel(label string) bool {
	if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
		return false
	}
	for _, r := range label {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' {
			continue
		}
		return false
	}
	return true
}
