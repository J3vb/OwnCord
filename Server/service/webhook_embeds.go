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

// WebhookEmbed is the Discord-style embed a post may carry. Only the text parts are used, and a picture's
// address becomes a link; color is ignored.
type WebhookEmbed struct {
	Title       string               `json:"title"`
	Description string               `json:"description"`
	URL         string               `json:"url"`
	Timestamp   string               `json:"timestamp"`
	Fields      []WebhookEmbedField  `json:"fields"`
	Footer      *WebhookEmbedFooter  `json:"footer"`
	Author      *WebhookEmbedAuthor  `json:"author"`
	Image       *webhookEmbedPicture `json:"image"`
	Thumbnail   *webhookEmbedPicture `json:"thumbnail"`
}

// WebhookEmbedAuthor is an embed's author line.
type WebhookEmbedAuthor struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

// WebhookEmbedFooter is an embed's footer line.
type WebhookEmbedFooter struct {
	Text string `json:"text"`
}

// webhookEmbedPicture is an embed's image or thumbnail; only its address is read.
type webhookEmbedPicture struct {
	URL string `json:"url"`
}

// pictureLink is the picture's address when it is http or https, else "".
func (p *webhookEmbedPicture) pictureLink() string {
	if p == nil {
		return ""
	}
	if u := strings.TrimSpace(p.URL); isHTTPURL(u) {
		return u
	}
	return ""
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

// embedMarkdown renders one embed as message text: the author (linked when its url is http or https), a bold
// title (linked the same way), the description, a "**name**: value" line per field, the image and thumbnail
// addresses, and the footer as a subtext line.
func embedMarkdown(e *WebhookEmbed) string {
	var lines []string
	if e.Author != nil && strings.TrimSpace(e.Author.Name) != "" {
		name := strings.TrimSpace(e.Author.Name)
		if u := strings.TrimSpace(e.Author.URL); isHTTPURL(u) {
			name = fmt.Sprintf("[%s](%s)", name, u)
		}
		lines = append(lines, "*"+name+"*")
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
	for _, p := range []*webhookEmbedPicture{e.Image, e.Thumbnail} {
		if u := p.pictureLink(); u != "" {
			lines = append(lines, u)
		}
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
