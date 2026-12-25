package service

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	// githubBodyRunes bounds the issue, pull request, comment and release text a GitHub event shows.
	githubBodyRunes = 500
	// githubPushCommits is how many commits a push lists before "and N more".
	githubPushCommits = 5
)

type githubUser struct {
	Login   string `json:"login"`
	HTMLURL string `json:"html_url"`
}

type githubItem struct {
	Number      int64           `json:"number"`
	Title       string          `json:"title"`
	HTMLURL     string          `json:"html_url"`
	Body        string          `json:"body"`
	Merged      bool            `json:"merged"`
	PullRequest json.RawMessage `json:"pull_request"`
}

type githubText struct {
	Body     string `json:"body"`
	HTMLURL  string `json:"html_url"`
	State    string `json:"state"`
	CommitID string `json:"commit_id"`
}

type githubEvent struct {
	Action     string `json:"action"`
	Zen        string `json:"zen"`
	Ref        string `json:"ref"`
	RefType    string `json:"ref_type"`
	Compare    string `json:"compare"`
	Deleted    bool   `json:"deleted"`
	Repository *struct {
		FullName string `json:"full_name"`
		HTMLURL  string `json:"html_url"`
	} `json:"repository"`
	Sender  *githubUser `json:"sender"`
	Commits []struct {
		ID      string `json:"id"`
		Message string `json:"message"`
		URL     string `json:"url"`
		Author  struct {
			Name     string `json:"name"`
			Username string `json:"username"`
		} `json:"author"`
	} `json:"commits"`
	PullRequest *githubItem `json:"pull_request"`
	Issue       *githubItem `json:"issue"`
	Comment     *githubText `json:"comment"`
	Review      *githubText `json:"review"`
	Release     *struct {
		Name    string `json:"name"`
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
		Body    string `json:"body"`
	} `json:"release"`
	Forkee *struct {
		FullName string `json:"full_name"`
		HTMLURL  string `json:"html_url"`
	} `json:"forkee"`
}

// clip shortens s to at most n runes, marking a cut with an ellipsis.
func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n]) + "…"
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return strings.TrimSpace(line)
}

func shortSHA(sha string) string {
	if len(sha) > 7 {
		return sha[:7]
	}
	return sha
}

// itemKind names an issue event's item: a pull request's comments arrive as issue comments.
func (it *githubItem) itemKind() string {
	if len(it.PullRequest) > 0 && string(it.PullRequest) != "null" {
		return "pull request"
	}
	return "issue"
}

func (ev *githubEvent) repo() string {
	if ev.Repository == nil {
		return ""
	}
	return ev.Repository.FullName
}

// githubPush lists a push's commits, newest last, or reports false for a push with none (a branch delete or a
// tag push), which GitHub also announces as its own event.
func (ev *githubEvent) push() (WebhookEmbed, bool) {
	if ev.Deleted || len(ev.Commits) == 0 {
		return WebhookEmbed{}, false
	}
	branch := strings.TrimPrefix(strings.TrimPrefix(ev.Ref, "refs/heads/"), "refs/tags/")
	noun := "commits"
	if len(ev.Commits) == 1 {
		noun = "commit"
	}
	var lines []string
	for i, c := range ev.Commits {
		if i == githubPushCommits {
			lines = append(lines, fmt.Sprintf("and %d more", len(ev.Commits)-githubPushCommits))
			break
		}
		sha := "`" + shortSHA(c.ID) + "`"
		if isHTTPURL(c.URL) {
			sha = fmt.Sprintf("[%s](%s)", sha, c.URL)
		}
		who := c.Author.Username
		if who == "" {
			who = c.Author.Name
		}
		lines = append(lines, fmt.Sprintf("%s %s - %s", sha, clip(firstLine(c.Message), 100), who))
	}
	return WebhookEmbed{
		Title:       fmt.Sprintf("[%s:%s] %d new %s", ev.repo(), branch, len(ev.Commits), noun),
		URL:         ev.Compare,
		Description: strings.Join(lines, "\n"),
	}, true
}

// itemEvent is an opened, closed (or merged) or reopened issue or pull request.
func (ev *githubEvent) itemEvent(it *githubItem, kind string) (WebhookEmbed, bool) {
	action := ev.Action
	switch action {
	case "opened", "reopened":
	case "closed":
		if it.Merged {
			action = "merged"
		}
	default:
		return WebhookEmbed{}, false
	}
	e := WebhookEmbed{
		Title: fmt.Sprintf("[%s] %s %s: #%d %s", ev.repo(), upperFirst(kind), action, it.Number, it.Title),
		URL:   it.HTMLURL,
	}
	if ev.Action == "opened" {
		e.Description = clip(it.Body, githubBodyRunes)
	}
	return e, true
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// commentEvent is a new comment, on an issue or pull request when it is the comment's own item.
func (ev *githubEvent) commentEvent(it *githubItem, kind string) (WebhookEmbed, bool) {
	if ev.Action != "created" || ev.Comment == nil || it == nil {
		return WebhookEmbed{}, false
	}
	return WebhookEmbed{
		Title:       fmt.Sprintf("[%s] New comment on %s #%d: %s", ev.repo(), kind, it.Number, it.Title),
		URL:         ev.Comment.HTMLURL,
		Description: clip(ev.Comment.Body, githubBodyRunes),
	}, true
}

// githubEventEmbeds maps each shown GitHub event to the message it makes; an event not listed is not shown.
var githubEventEmbeds = map[string]func(ev *githubEvent, event string) (WebhookEmbed, bool){
	"ping":          (*githubEvent).pingEmbed,
	"push":          func(ev *githubEvent, _ string) (WebhookEmbed, bool) { return ev.push() },
	"pull_request":  (*githubEvent).pullRequestEmbed,
	"issues":        (*githubEvent).issueEmbed,
	"issue_comment": (*githubEvent).issueCommentEmbed,
	"pull_request_review_comment": func(ev *githubEvent, _ string) (WebhookEmbed, bool) {
		return ev.commentEvent(ev.PullRequest, "pull request")
	},
	"pull_request_review": (*githubEvent).reviewEmbed,
	"commit_comment":      (*githubEvent).commitCommentEmbed,
	"release":             (*githubEvent).releaseEmbed,
	"create":              (*githubEvent).refEmbed,
	"delete":              (*githubEvent).refEmbed,
	"fork":                (*githubEvent).forkEmbed,
	"watch":               (*githubEvent).starEmbed,
}

// githubEmbed is the message one GitHub event makes, false for an event or action that is not shown.
func (ev *githubEvent) githubEmbed(event string) (WebhookEmbed, bool) {
	if f, ok := githubEventEmbeds[event]; ok {
		return f(ev, event)
	}
	return WebhookEmbed{}, false
}

func (ev *githubEvent) pingEmbed(string) (WebhookEmbed, bool) {
	return WebhookEmbed{Title: fmt.Sprintf("[%s] Webhook connected", ev.repo()), Description: ev.Zen}, true
}

func (ev *githubEvent) pullRequestEmbed(string) (WebhookEmbed, bool) {
	if ev.PullRequest == nil {
		return WebhookEmbed{}, false
	}
	return ev.itemEvent(ev.PullRequest, "pull request")
}

func (ev *githubEvent) issueEmbed(string) (WebhookEmbed, bool) {
	if ev.Issue == nil {
		return WebhookEmbed{}, false
	}
	return ev.itemEvent(ev.Issue, "issue")
}

func (ev *githubEvent) issueCommentEmbed(string) (WebhookEmbed, bool) {
	if ev.Issue == nil {
		return WebhookEmbed{}, false
	}
	return ev.commentEvent(ev.Issue, ev.Issue.itemKind())
}

func (ev *githubEvent) reviewEmbed(string) (WebhookEmbed, bool) {
	if ev.Action != "submitted" || ev.Review == nil || ev.PullRequest == nil {
		return WebhookEmbed{}, false
	}
	state := strings.ReplaceAll(strings.ToLower(ev.Review.State), "_", " ")
	return WebhookEmbed{
		Title:       fmt.Sprintf("[%s] Pull request review submitted: #%d %s", ev.repo(), ev.PullRequest.Number, ev.PullRequest.Title),
		URL:         ev.Review.HTMLURL,
		Description: strings.TrimSpace(upperFirst(state) + "\n" + clip(ev.Review.Body, githubBodyRunes)),
	}, true
}

func (ev *githubEvent) commitCommentEmbed(string) (WebhookEmbed, bool) {
	if ev.Action != "created" || ev.Comment == nil {
		return WebhookEmbed{}, false
	}
	return WebhookEmbed{
		Title:       fmt.Sprintf("[%s] New comment on commit %#q", ev.repo(), shortSHA(ev.Comment.CommitID)),
		URL:         ev.Comment.HTMLURL,
		Description: clip(ev.Comment.Body, githubBodyRunes),
	}, true
}

func (ev *githubEvent) releaseEmbed(string) (WebhookEmbed, bool) {
	if ev.Action != "published" || ev.Release == nil {
		return WebhookEmbed{}, false
	}
	name := ev.Release.Name
	if strings.TrimSpace(name) == "" {
		name = ev.Release.TagName
	}
	return WebhookEmbed{
		Title:       fmt.Sprintf("[%s] New release published: %s", ev.repo(), name),
		URL:         ev.Release.HTMLURL,
		Description: clip(ev.Release.Body, githubBodyRunes),
	}, true
}

// refEmbed is a branch or tag created or deleted.
func (ev *githubEvent) refEmbed(event string) (WebhookEmbed, bool) {
	if ev.RefType != "branch" && ev.RefType != "tag" {
		return WebhookEmbed{}, false
	}
	verb := "created"
	if event == "delete" {
		verb = "deleted"
	}
	return WebhookEmbed{Title: fmt.Sprintf("[%s] %s %s: %s", ev.repo(), upperFirst(ev.RefType), verb, ev.Ref)}, true
}

func (ev *githubEvent) forkEmbed(string) (WebhookEmbed, bool) {
	if ev.Forkee == nil {
		return WebhookEmbed{}, false
	}
	return WebhookEmbed{Title: fmt.Sprintf("[%s] Fork created: %s", ev.repo(), ev.Forkee.FullName), URL: ev.Forkee.HTMLURL}, true
}

// starEmbed is a new star; GitHub sends a star as a watch event with the action "started".
func (ev *githubEvent) starEmbed(string) (WebhookEmbed, bool) {
	if ev.Action != "started" {
		return WebhookEmbed{}, false
	}
	url := ""
	if ev.Repository != nil {
		url = ev.Repository.HTMLURL
	}
	return WebhookEmbed{Title: fmt.Sprintf("[%s] New star added", ev.repo()), URL: url}, true
}

// GitHubWebhookInput turns a GitHub event (its X-GitHub-Event name and JSON body) into a post. ok is false for
// an event this server does not show; the caller answers it as accepted. The post never pings anyone: GitHub
// text is written by whoever opened the issue or pushed the commit.
func GitHubWebhookInput(event string, body []byte) (in WebhookPostInput, ok bool, err error) {
	var ev githubEvent
	if err := json.Unmarshal(body, &ev); err != nil {
		return WebhookPostInput{}, false, fmt.Errorf("%w: the body is not a GitHub event", ErrBadRequest)
	}
	e, ok := ev.githubEmbed(event)
	if !ok {
		return WebhookPostInput{}, false, nil
	}
	if ev.Sender != nil && ev.Sender.Login != "" {
		e.Author = &WebhookEmbedAuthor{Name: ev.Sender.Login, URL: ev.Sender.HTMLURL}
	}
	return WebhookPostInput{
		Username:        "GitHub",
		Embeds:          []WebhookEmbed{e},
		AllowedMentions: &WebhookAllowedMentions{Parse: []string{}},
	}, true, nil
}
