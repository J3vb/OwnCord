package api

import "github.com/J3vb/OwnCord/Server/redact"

// redactWebhookToken replaces the token segment of any webhook post path in s with "***", so a log line
// never carries the credential.
func redactWebhookToken(s string) string {
	return redact.WebhookToken(s)
}

// logPath is a request path made safe and bounded for a log attribute.
func logPath(p string) string {
	return truncateForLog(redactWebhookToken(p), maxLoggedPathLen)
}
