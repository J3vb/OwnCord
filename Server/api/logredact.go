package api

import "regexp"

// webhookTokenInPath matches the credential segment of an incoming-webhook post path, under either prefix.
var webhookTokenInPath = regexp.MustCompile(`(/api/(?:v1/)?webhooks/[^/\s"'?]*/)[^/\s"'?]+`)

// redactWebhookToken replaces the token segment of any webhook post path in s with "***", so a log line
// never carries the credential.
func redactWebhookToken(s string) string {
	return webhookTokenInPath.ReplaceAllString(s, "${1}***")
}

// logPath is a request path made safe and bounded for a log attribute.
func logPath(p string) string {
	return truncateForLog(redactWebhookToken(p), maxLoggedPathLen)
}
