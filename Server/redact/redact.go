// Package redact removes credentials from strings that are about to be logged or traced. It imports nothing
// from the server, so both the API and the telemetry layer can use it.
package redact

import (
	"fmt"
	"regexp"
	"strings"
)

// idSegment is the webhook id segment: it ends at a slash, spelled plainly or as %2F.
const idSegment = `(?:[^/\s"'?%]|%[013-9a-fA-F][0-9a-fA-F]|%2[0-9a-eA-E])*`

// webhookTokenInPath matches the credential segment of an incoming-webhook post path, under either prefix.
var webhookTokenInPath = regexp.MustCompile(`(/api/(?:v1/)?webhooks/` + idSegment + `/)[^/\s"'?]+`)

// escapedWebhookPath matches the same route shape when any character of the fixed part is percent-encoded
// (the router does not route such a path, but the WAF sees and logs it). Everything after the id segment is
// the credential's side of the path, so it is all replaced.
var escapedWebhookPath = regexp.MustCompile(
	`(` + tolerant("/api/") + `(?:` + tolerant("v1/") + `)?` + tolerant("webhooks/") + idSegment + `(?:/|%2[fF]))[^\s"'?]+`)

// tolerant returns a pattern for lit in which each character may also be spelled as a %XX escape.
func tolerant(lit string) string {
	var b strings.Builder
	for _, c := range []byte(lit) {
		if c == '/' {
			b.WriteString(`(?:/|%2[fF])`)
			continue
		}
		fmt.Fprintf(&b, `(?:%s|%%%02x|%%%02X)`, regexp.QuoteMeta(string(c)), c, c)
	}
	return b.String()
}

// WebhookToken replaces the token segment of any webhook post path in s with "***", so a log line or a
// trace attribute never carries the credential. A path whose fixed part is percent-encoded is matched too,
// and everything after its id segment is replaced.
func WebhookToken(s string) string {
	s = webhookTokenInPath.ReplaceAllString(s, "${1}***")
	if !strings.Contains(s, "%") {
		return s
	}
	return escapedWebhookPath.ReplaceAllStringFunc(s, func(m string) string {
		sub := escapedWebhookPath.FindStringSubmatch(m)
		if len(sub) < 2 || !strings.Contains(sub[1], "%") {
			return m
		}
		return sub[1] + "***"
	})
}
