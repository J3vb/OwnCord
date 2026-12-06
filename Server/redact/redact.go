// Package redact removes credentials from strings that are about to be logged or traced. It imports nothing
// from the server, so both the API and the telemetry layer can use it.
package redact

import "regexp"

// webhookTokenInPath matches the credential segment of an incoming-webhook post path, under either prefix.
var webhookTokenInPath = regexp.MustCompile(`(/api/(?:v1/)?webhooks/[^/\s"'?]*/)[^/\s"'?]+`)

// WebhookToken replaces the token segment of any webhook post path in s with "***", so a log line or a
// trace attribute never carries the credential.
func WebhookToken(s string) string {
	return webhookTokenInPath.ReplaceAllString(s, "${1}***")
}
