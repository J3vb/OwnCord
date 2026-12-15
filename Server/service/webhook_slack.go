package service

import (
	"regexp"
	"strings"
)

// SlackWebhookPayload is the JSON a Slack-style tool posts: text, attachments and simple blocks. Icons and
// colors are ignored.
type SlackWebhookPayload struct {
	Text        string            `json:"text"`
	Username    string            `json:"username"`
	Attachments []slackAttachment `json:"attachments"`
	Blocks      []slackBlock      `json:"blocks"`
}

type slackAttachment struct {
	Fallback   string `json:"fallback"`
	Pretext    string `json:"pretext"`
	AuthorName string `json:"author_name"`
	AuthorLink string `json:"author_link"`
	Title      string `json:"title"`
	TitleLink  string `json:"title_link"`
	Text       string `json:"text"`
	ImageURL   string `json:"image_url"`
	ThumbURL   string `json:"thumb_url"`
	Footer     string `json:"footer"`
	Fields     []struct {
		Title string `json:"title"`
		Value string `json:"value"`
	} `json:"fields"`
}

type slackText struct {
	Text string `json:"text"`
}

// slackBlock is a Block Kit block; only header and section text is read.
type slackBlock struct {
	Type   string      `json:"type"`
	Text   *slackText  `json:"text"`
	Fields []slackText `json:"fields"`
}

// slackSpecial matches Slack's angle-bracket markup: <url|label>, <url>, <!here>, <@U123>.
var slackSpecial = regexp.MustCompile(`<([^<>|\s]+)(?:\|([^<>]*))?>`)

// slackMarkup turns Slack's message markup into OwnCord's: links become markdown links, <!here> and
// <!channel> become @here and @everyone, user and channel references lose their brackets, and the three
// escaped characters come back.
func slackMarkup(s string) string {
	s = slackSpecial.ReplaceAllStringFunc(s, func(m string) string {
		sub := slackSpecial.FindStringSubmatch(m)
		target, label := sub[1], strings.TrimSpace(sub[2])
		switch {
		case target == "!here":
			return "@here"
		case target == "!channel" || target == "!everyone":
			return "@everyone"
		case strings.HasPrefix(target, "!"):
			return label
		case strings.HasPrefix(target, "@") || strings.HasPrefix(target, "#"):
			if label != "" {
				return target[:1] + label
			}
			return target
		case isHTTPURL(target) && label != "":
			return "[" + label + "](" + target + ")"
		case isHTTPURL(target):
			return target
		}
		return m
	})
	return strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&").Replace(s)
}

func (a *slackAttachment) embed() WebhookEmbed {
	var e WebhookEmbed
	if a.AuthorName != "" {
		e.Author = &WebhookEmbedAuthor{Name: slackMarkup(a.AuthorName), URL: a.AuthorLink}
	}
	e.Title, e.URL = slackMarkup(a.Title), a.TitleLink
	var desc []string
	for _, s := range []string{a.Pretext, a.Text} {
		if strings.TrimSpace(s) != "" {
			desc = append(desc, slackMarkup(s))
		}
	}
	for _, f := range a.Fields {
		e.Fields = append(e.Fields, WebhookEmbedField{Name: slackMarkup(f.Title), Value: slackMarkup(f.Value)})
	}
	if len(desc) == 0 && e.Title == "" && len(e.Fields) == 0 {
		desc = append(desc, slackMarkup(a.Fallback))
	}
	e.Description = strings.Join(desc, "\n")
	if a.ImageURL != "" {
		e.Image = &webhookEmbedPicture{URL: a.ImageURL}
	}
	if a.ThumbURL != "" {
		e.Thumbnail = &webhookEmbedPicture{URL: a.ThumbURL}
	}
	if a.Footer != "" {
		e.Footer = &WebhookEmbedFooter{Text: slackMarkup(a.Footer)}
	}
	return e
}

// blocksText is the text of the header and section blocks, one per line.
func blocksText(blocks []slackBlock) string {
	var lines []string
	for _, b := range blocks {
		if b.Type != "header" && b.Type != "section" {
			continue
		}
		if b.Text != nil && strings.TrimSpace(b.Text.Text) != "" {
			line := b.Text.Text
			if b.Type == "header" {
				line = "**" + strings.TrimSpace(line) + "**"
			}
			lines = append(lines, line)
		}
		for _, f := range b.Fields {
			if strings.TrimSpace(f.Text) != "" {
				lines = append(lines, f.Text)
			}
		}
	}
	return strings.Join(lines, "\n")
}

// Input is the post a Slack-style payload makes. The blocks are used only when there is no text, since a tool
// that sends both sends the text as their summary.
func (p *SlackWebhookPayload) Input() WebhookPostInput {
	text := p.Text
	if strings.TrimSpace(text) == "" {
		text = blocksText(p.Blocks)
	}
	in := WebhookPostInput{Content: slackMarkup(text), Username: p.Username}
	for i := range p.Attachments {
		in.Embeds = append(in.Embeds, p.Attachments[i].embed())
	}
	return in
}
