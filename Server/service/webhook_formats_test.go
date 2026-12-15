package service

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestSlackMarkup(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"<https://ci.example/1|Build 1> passed": "[Build 1](https://ci.example/1) passed",
		"see <https://ci.example/2>":            "see https://ci.example/2",
		"<!here> and <!channel>":                "@here and @everyone",
		"<!everyone>":                           "@everyone",
		"<!subteam^S1|devs> ping":               "devs ping",
		"hi <@U123> in <#C9|general>":           "hi @U123 in #general",
		"a &lt;b&gt; &amp; c":                   "a <b> & c",
		"<javascript:alert(1)|x>":               "<javascript:alert(1)|x>",
	} {
		if got := slackMarkup(in); got != want {
			t.Errorf("slackMarkup(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSlackPayloadInput(t *testing.T) {
	t.Parallel()
	var p SlackWebhookPayload
	body := `{"text":"Deploy <https://x.example|done>","username":"ci","attachments":[{"pretext":"pre","title":"Build",
		"title_link":"https://ci.example/1","text":"ok","fields":[{"title":"Branch","value":"main"}],"footer":"ci-01",
		"image_url":"https://img.example/a.png","author_name":"Ann"}]}`
	if err := json.Unmarshal([]byte(body), &p); err != nil {
		t.Fatalf("decode: %v", err)
	}
	in := p.Input()
	got := webhookText(in.Content, in.Embeds)
	for _, want := range []string{
		"Deploy [done](https://x.example)", "*Ann*", "**[Build](https://ci.example/1)**", "pre\nok",
		"**Branch**: main", "https://img.example/a.png", "-# ci-01",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("text %q lacks %q", got, want)
		}
	}
	if in.Username != "ci" {
		t.Errorf("username = %q", in.Username)
	}

	blocks := SlackWebhookPayload{Blocks: []slackBlock{
		{Type: "header", Text: &slackText{Text: "Alert"}},
		{Type: "section", Text: &slackText{Text: "CPU high"}, Fields: []slackText{{Text: "host: a"}}},
		{Type: "divider"},
	}}
	if got := blocks.Input().Content; got != "**Alert**\nCPU high\nhost: a" {
		t.Errorf("blocks text = %q", got)
	}
	fallback := SlackWebhookPayload{Attachments: []slackAttachment{{Fallback: "only fallback"}}}
	if got := webhookText("", fallback.Input().Embeds); got != "only fallback" {
		t.Errorf("fallback = %q", got)
	}
}

func githubInput(t *testing.T, event, body string) (WebhookPostInput, bool) {
	t.Helper()
	in, ok, err := GitHubWebhookInput(event, []byte(body))
	if err != nil {
		t.Fatalf("%s: %v", event, err)
	}
	return in, ok
}

func TestGitHubWebhookInput_Events(t *testing.T) {
	t.Parallel()
	repo := `"repository":{"full_name":"acme/app","html_url":"https://github.com/acme/app"},"sender":{"login":"ann","html_url":"https://github.com/ann"}`
	for name, c := range map[string]struct {
		event, body string
		want        []string
	}{
		"ping": {"ping", `{"zen":"Keep it simple.",` + repo + `}`, []string{"[acme/app] Webhook connected", "Keep it simple."}},
		"push": {"push", `{"ref":"refs/heads/main","compare":"https://github.com/acme/app/compare/a...b",` + repo + `,
			"commits":[{"id":"0123456789ab","message":"Fix login\n\nlong body","url":"https://github.com/acme/app/commit/0123456","author":{"name":"Ann","username":"ann"}}]}`,
			[]string{"**[[acme/app:main] 1 new commit](https://github.com/acme/app/compare/a...b)**", "[`0123456`](https://github.com/acme/app/commit/0123456) Fix login - ann", "*[ann](https://github.com/ann)*"}},
		"pr opened": {"pull_request", `{"action":"opened",` + repo + `,"pull_request":{"number":7,"title":"Add X","html_url":"https://github.com/acme/app/pull/7","body":"Adds X"}}`,
			[]string{"Pull request opened: #7 Add X", "Adds X"}},
		"pr merged": {"pull_request", `{"action":"closed",` + repo + `,"pull_request":{"number":7,"title":"Add X","merged":true}}`,
			[]string{"Pull request merged: #7 Add X"}},
		"issue closed": {"issues", `{"action":"closed",` + repo + `,"issue":{"number":3,"title":"Bug"}}`, []string{"Issue closed: #3 Bug"}},
		"pr comment": {"issue_comment", `{"action":"created",` + repo + `,"issue":{"number":7,"title":"Add X","pull_request":{"url":"u"}},"comment":{"body":"LGTM","html_url":"https://github.com/c/1"}}`,
			[]string{"New comment on pull request #7: Add X", "LGTM"}},
		"issue comment": {"issue_comment", `{"action":"created",` + repo + `,"issue":{"number":3,"title":"Bug"},"comment":{"body":"same here"}}`,
			[]string{"New comment on issue #3: Bug"}},
		"review": {"pull_request_review", `{"action":"submitted",` + repo + `,"pull_request":{"number":7,"title":"Add X"},"review":{"state":"changes_requested","body":"nit"}}`,
			[]string{"Pull request review submitted: #7 Add X", "Changes requested\nnit"}},
		"review comment": {"pull_request_review_comment", `{"action":"created",` + repo + `,"pull_request":{"number":7,"title":"Add X"},"comment":{"body":"typo"}}`,
			[]string{"New comment on pull request #7: Add X", "typo"}},
		"commit comment": {"commit_comment", `{"action":"created",` + repo + `,"comment":{"body":"why","commit_id":"abcdef1234"}}`,
			[]string{"New comment on commit `abcdef1`"}},
		"release": {"release", `{"action":"published",` + repo + `,"release":{"tag_name":"v1.0.0","html_url":"https://github.com/r","body":"notes"}}`,
			[]string{"New release published: v1.0.0", "notes"}},
		"branch created": {"create", `{"ref":"feature","ref_type":"branch",` + repo + `}`, []string{"Branch created: feature"}},
		"tag deleted":    {"delete", `{"ref":"v0","ref_type":"tag",` + repo + `}`, []string{"Tag deleted: v0"}},
		"fork":           {"fork", `{` + repo + `,"forkee":{"full_name":"bob/app","html_url":"https://github.com/bob/app"}}`, []string{"Fork created: bob/app"}},
		"star":           {"watch", `{"action":"started",` + repo + `}`, []string{"[acme/app] New star added"}},
	} {
		in, ok := githubInput(t, c.event, c.body)
		if !ok {
			t.Errorf("%s: not shown", name)
			continue
		}
		got := webhookText(in.Content, in.Embeds)
		for _, want := range c.want {
			if !strings.Contains(got, want) {
				t.Errorf("%s: text %q lacks %q", name, got, want)
			}
		}
		if in.Username != "GitHub" || in.AllowedMentions == nil || len(in.AllowedMentions.Parse) != 0 {
			t.Errorf("%s: input %+v; want the GitHub name and no pings", name, in)
		}
	}
}

func TestGitHubWebhookInput_SkipsAndRefuses(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct{ event, body string }{
		"unknown event":     {"check_run", `{}`},
		"label on an issue": {"issues", `{"action":"labeled","issue":{"number":1}}`},
		"empty push":        {"push", `{"ref":"refs/tags/v1","commits":[]}`},
		"branch delete":     {"push", `{"deleted":true,"commits":[{"id":"a"}]}`},
		"unstar":            {"watch", `{"action":"deleted"}`},
		"draft release":     {"release", `{"action":"created","release":{"tag_name":"v1"}}`},
	} {
		if _, ok := githubInput(t, c.event, c.body); ok {
			t.Errorf("%s: shown, want skipped", name)
		}
	}
	if _, _, err := GitHubWebhookInput("push", []byte("not json")); err == nil {
		t.Error("a body that is not JSON was accepted")
	}
}

func TestGitHubPush_ListsAtMostFiveCommits(t *testing.T) {
	t.Parallel()
	commits := make([]string, 8)
	for i := range commits {
		commits[i] = `{"id":"c` + string(rune('0'+i)) + `","message":"m"}`
	}
	in, ok := githubInput(t, "push", `{"ref":"refs/heads/dev","commits":[`+strings.Join(commits, ",")+`]}`)
	got := webhookText(in.Content, in.Embeds)
	if !ok || !strings.Contains(got, "8 new commits") || !strings.Contains(got, "and 3 more") || strings.Contains(got, "`c5`") {
		t.Errorf("push text = %q", got)
	}
}

func TestClip(t *testing.T) {
	t.Parallel()
	if got := clip(" héllo ", 10); got != "héllo" {
		t.Errorf("clip short = %q", got)
	}
	if got := clip("ééééé", 3); got != "ééé…" {
		t.Errorf("clip long = %q", got)
	}
}

func TestEmbedMarkdown_PicturesAndAuthorLink(t *testing.T) {
	t.Parallel()
	e := WebhookEmbed{
		Author:    &WebhookEmbedAuthor{Name: "Grafana", URL: "https://grafana.example"},
		Image:     &webhookEmbedPicture{URL: "https://img.example/panel.png"},
		Thumbnail: &webhookEmbedPicture{URL: "data:image/png;base64,AAAA"},
	}
	got := embedMarkdown(&e)
	if got != "*[Grafana](https://grafana.example)*\nhttps://img.example/panel.png" {
		t.Errorf("embed = %q; want a linked author and only the http picture", got)
	}
}

func TestAllowedMentionsNarrow(t *testing.T) {
	t.Parallel()
	full := mentionSet{UserIDs: []int64{1, 2}, RoleIDs: []int64{5, 6}, Everyone: true, HereOnly: true}
	var none *WebhookAllowedMentions
	if got := none.narrow(full); !got.Everyone || len(got.UserIDs) != 2 || len(got.RoleIDs) != 2 {
		t.Errorf("nil narrow = %+v; want unchanged", got)
	}
	var listed WebhookAllowedMentions
	if err := json.Unmarshal([]byte(`{"parse":["roles"],"users":["2",9]}`), &listed); err != nil {
		t.Fatalf("decode: %v", err)
	}
	got := listed.narrow(full)
	if got.Everyone || got.HereOnly || len(got.UserIDs) != 1 || got.UserIDs[0] != 2 || len(got.RoleIDs) != 2 {
		t.Errorf("narrow = %+v; want user 2, both roles, no @everyone", got)
	}
	everyone := WebhookAllowedMentions{Parse: []string{"everyone", "users"}}
	if got := everyone.narrow(full); !got.Everyone || len(got.UserIDs) != 2 || len(got.RoleIDs) != 0 {
		t.Errorf("narrow everyone+users = %+v", got)
	}
	var bad WebhookAllowedMentions
	if err := json.Unmarshal([]byte(`{"users":["x"]}`), &bad); err == nil {
		t.Error("a non-numeric id was accepted")
	}
}

// allowed_mentions can take pings away but never add one the webhook does not allow.
func TestWebhookPost_AllowedMentions(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	quietHook := newWebhookFixture(t, false)
	res, err := quietHook.svc.Post(ctx, quietHook.id, quietHook.tok, WebhookPostInput{
		Content: "@everyone <@1>", AllowedMentions: &WebhookAllowedMentions{Parse: []string{"everyone", "users"}},
	})
	if err != nil || res.MentionsEveryone || len(res.Mentions) != 1 {
		t.Fatalf("post = %+v, %v; want user 1 pinged and no @everyone", res, err)
	}
	loudHook := newWebhookFixture(t, true)
	res, err = loudHook.svc.Post(ctx, loudHook.id, loudHook.tok, WebhookPostInput{
		Content: "@everyone <@1>", AllowedMentions: &WebhookAllowedMentions{Parse: []string{}},
	})
	if err != nil || res.MentionsEveryone || len(res.Mentions) != 0 {
		t.Fatalf("post = %+v, %v; want no pings", res, err)
	}
}
