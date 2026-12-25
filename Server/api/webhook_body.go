package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"

	"github.com/J3vb/OwnCord/Server/httperr"
	"github.com/J3vb/OwnCord/Server/service"
)

const (
	// webhookMaxBodySize caps the text of one webhook post: a JSON, form or plain-text body, or the text
	// fields of a multipart one.
	webhookMaxBodySize = 64 << 10
	// webhookMaxMultipartSize caps a whole multipart post. Its files are read and dropped, so a tool that
	// sends a file with its message still gets the message through.
	webhookMaxMultipartSize = 10 << 20
	// webhookMaxGitHubBodySize caps a GitHub event, whose push payloads list every changed file.
	webhookMaxGitHubBodySize = 2 << 20
	// webhookMaxSkippedNames bounds how many dropped file names the message lists.
	webhookMaxSkippedNames = 10
)

// webhookPayload is the JSON a caller posts: Discord's shape, plus Slack's text. Picture URLs are not read;
// allowed_mentions can only take pings away.
type webhookPayload struct {
	Content         string                          `json:"content"`
	Text            string                          `json:"text"`
	Username        string                          `json:"username"`
	Embeds          []service.WebhookEmbed          `json:"embeds"`
	AllowedMentions *service.WebhookAllowedMentions `json:"allowed_mentions"`
}

func (p *webhookPayload) input() service.WebhookPostInput {
	content := p.Content
	if strings.TrimSpace(content) == "" {
		content = p.Text
	}
	return service.WebhookPostInput{Content: content, Username: p.Username, Embeds: p.Embeds, AllowedMentions: p.AllowedMentions}
}

// errWebhookBody is a body the route cannot read; its text is the 400 message.
type errWebhookBody struct{ msg string }

func (e *errWebhookBody) Error() string { return e.msg }

var errWebhookTooLarge = errors.New("the message is too large")

// webhookBody is what a post or edit carried, before it is read as Discord's, Slack's or GitHub's format.
type webhookBody struct {
	// json is the JSON document: the whole body, payload_json of a form, or GitHub's form-encoded payload.
	json []byte
	// plain is set for a text/plain body and for a form's own content field, used when json is empty.
	plain    string
	username string
	// skipped names the files a multipart post carried, which are not attached.
	skipped []string
}

// readWebhookBody reads a post's body in any of the shapes webhook tools send: JSON, text/plain,
// application/x-www-form-urlencoded and multipart/form-data. limit caps every shape but multipart. A form's payload_json (Discord) or payload
// (GitHub) field is its JSON; otherwise its content and username fields are the message.
func readWebhookBody(w http.ResponseWriter, r *http.Request, limit int64) (webhookBody, error) {
	mt, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mt == "multipart/form-data" {
		return readWebhookMultipart(http.MaxBytesReader(w, r.Body, webhookMaxMultipartSize), params["boundary"])
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			return webhookBody{}, errWebhookTooLarge
		}
		return webhookBody{}, &errWebhookBody{"could not read the request body"}
	}
	switch mt {
	case "text/plain":
		return webhookBody{plain: string(body)}, nil
	case "application/x-www-form-urlencoded":
		form, err := url.ParseQuery(string(body))
		if err != nil {
			return webhookBody{}, &errWebhookBody{"the form could not be read"}
		}
		return formWebhookBody(form.Get, nil), nil
	}
	return webhookBody{json: body}, nil
}

func formWebhookBody(get func(string) string, skipped []string) webhookBody {
	b := webhookBody{plain: get("content"), username: get("username"), skipped: skipped}
	for _, key := range []string{"payload_json", "payload"} {
		if v := get(key); strings.TrimSpace(v) != "" {
			b.json = []byte(v)
			break
		}
	}
	return b
}

// readWebhookMultipart streams a multipart body: text fields are kept up to webhookMaxBodySize together, file
// parts are drained and only their names kept.
func readWebhookMultipart(body io.Reader, boundary string) (webhookBody, error) {
	if boundary == "" {
		return webhookBody{}, &errWebhookBody{"the form has no boundary"}
	}
	mr := multipart.NewReader(body, boundary)
	fields := map[string]string{}
	var skipped []string
	budget := int64(webhookMaxBodySize)
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return webhookBody{}, multipartErr(err)
		}
		if name := part.FileName(); name != "" {
			if _, err := io.Copy(io.Discard, part); err != nil {
				return webhookBody{}, multipartErr(err)
			}
			skipped = append(skipped, name)
			continue
		}
		v, err := io.ReadAll(io.LimitReader(part, budget+1))
		if err != nil {
			return webhookBody{}, multipartErr(err)
		}
		budget -= int64(len(v))
		if budget < 0 {
			return webhookBody{}, errWebhookTooLarge
		}
		fields[part.FormName()] = string(v)
	}
	return formWebhookBody(func(k string) string { return fields[k] }, skipped), nil
}

func multipartErr(err error) error {
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return errWebhookTooLarge
	}
	return &errWebhookBody{"the form could not be read"}
}

// discordInput reads a body as Discord's format (with Slack's text alias), noting any files it dropped.
func (b webhookBody) discordInput() (service.WebhookPostInput, error) {
	var in service.WebhookPostInput
	if len(b.json) > 0 {
		var p webhookPayload
		if err := json.Unmarshal(b.json, &p); err != nil {
			return service.WebhookPostInput{}, &errWebhookBody{"the body must be JSON or plain text"}
		}
		in = p.input()
	}
	if strings.TrimSpace(in.Content) == "" {
		in.Content = b.plain
	}
	if in.Username == "" {
		in.Username = b.username
	}
	in.Content = withSkippedFiles(in.Content, b.skipped)
	return in, nil
}

// slackInput reads a body as Slack's format.
func (b webhookBody) slackInput() (service.WebhookPostInput, error) {
	in := service.WebhookPostInput{Content: b.plain, Username: b.username}
	if len(b.json) > 0 {
		var p service.SlackWebhookPayload
		if err := json.Unmarshal(b.json, &p); err != nil {
			return service.WebhookPostInput{}, &errWebhookBody{"the body must be JSON"}
		}
		in = p.Input()
	}
	in.Content = withSkippedFiles(in.Content, b.skipped)
	return in, nil
}

// withSkippedFiles adds a small line naming the files a post carried that were not attached.
func withSkippedFiles(content string, names []string) string {
	if len(names) == 0 {
		return content
	}
	shown := names
	if len(shown) > webhookMaxSkippedNames {
		shown = shown[:webhookMaxSkippedNames]
	}
	line := "-# Not attached: " + strings.Join(shown, ", ")
	if extra := len(names) - len(shown); extra > 0 {
		line += fmt.Sprintf(" and %d more", extra)
	}
	if strings.TrimSpace(content) == "" {
		return line
	}
	return content + "\n" + line
}

// writeWebhookBodyError answers a body the route could not read.
func writeWebhookBodyError(w http.ResponseWriter, err error) {
	if errors.Is(err, errWebhookTooLarge) {
		writeErr(w, http.StatusRequestEntityTooLarge, httperr.CodeBadRequest, "the message is too large")
		return
	}
	msg := "the request body could not be read"
	if be, ok := errors.AsType[*errWebhookBody](err); ok {
		msg = be.msg
	}
	writeErr(w, http.StatusBadRequest, httperr.CodeBadRequest, msg)
}
