package service

import (
	"fmt"
	"net/url"
	"strings"
)

const (
	maxWebhookEmbeds      = 10
	maxWebhookEmbedFields = 25
)

// WebhookEmbed is the Discord-style embed a post may carry. Only the text parts are used: color and any
// picture are ignored.
type WebhookEmbed struct {
	Title       string              `json:"title"`
	Description string              `json:"description"`
	URL         string              `json:"url"`
	Timestamp   string              `json:"timestamp"`
	Fields      []WebhookEmbedField `json:"fields"`
	Footer      *struct {
		Text string `json:"text"`
	} `json:"footer"`
	Author *struct {
		Name string `json:"name"`
	} `json:"author"`
}

// WebhookEmbedField is one name and value of an embed.
type WebhookEmbedField struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Inline bool   `json:"inline"`
}

func isHTTPURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// embedMarkdown renders one embed as message text: the author, a bold title (linked when its url is http or
// https), the description, a "**name**: value" line per field and the footer as a subtext line.
func embedMarkdown(e *WebhookEmbed) string {
	var lines []string
	if e.Author != nil && strings.TrimSpace(e.Author.Name) != "" {
		lines = append(lines, "*"+strings.TrimSpace(e.Author.Name)+"*")
	}
	if title := strings.TrimSpace(e.Title); title != "" {
		if isHTTPURL(strings.TrimSpace(e.URL)) {
			lines = append(lines, fmt.Sprintf("**[%s](%s)**", title, strings.TrimSpace(e.URL)))
		} else {
			lines = append(lines, "**"+title+"**")
		}
	}
	if d := strings.TrimSpace(e.Description); d != "" {
		lines = append(lines, d)
	}
	for i, f := range e.Fields {
		if i == maxWebhookEmbedFields {
			break
		}
		name, value := strings.TrimSpace(f.Name), strings.TrimSpace(f.Value)
		if name == "" && value == "" {
			continue
		}
		lines = append(lines, "**"+name+"**: "+value)
	}
	var foot []string
	if e.Footer != nil && strings.TrimSpace(e.Footer.Text) != "" {
		foot = append(foot, strings.TrimSpace(e.Footer.Text))
	}
	if ts := strings.TrimSpace(e.Timestamp); ts != "" {
		foot = append(foot, ts)
	}
	if len(foot) > 0 {
		lines = append(lines, "-# "+strings.Join(foot, " · "))
	}
	return strings.Join(lines, "\n")
}

// webhookText is the message text of a post: its content, then each embed (at most maxWebhookEmbeds) as
// markdown, blank-line separated.
func webhookText(content string, embeds []WebhookEmbed) string {
	parts := make([]string, 0, len(embeds)+1)
	if c := strings.TrimSpace(content); c != "" {
		parts = append(parts, c)
	}
	for i := range embeds {
		if i == maxWebhookEmbeds {
			break
		}
		if md := embedMarkdown(&embeds[i]); md != "" {
			parts = append(parts, md)
		}
	}
	return strings.Join(parts, "\n\n")
}
