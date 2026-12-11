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

// githubEmbed is the message one GitHub event makes, false for an event or action that is not shown.
func (ev *githubEvent) githubEmbed(event string) (WebhookEmbed, bool) {
	repo := ev.repo()
	switch event {
	case "ping":
		return WebhookEmbed{Title: fmt.Sprintf("[%s] Webhook connected", repo), Description: ev.Zen}, true
	case "push":
		return ev.push()
	case "pull_request":
		if ev.PullRequest != nil {
			return ev.itemEvent(ev.PullRequest, "pull request")
		}
	case "issues":
		if ev.Issue != nil {
			return ev.itemEvent(ev.Issue, "issue")
		}
	case "issue_comment":
		if ev.Issue != nil {
			return ev.commentEvent(ev.Issue, ev.Issue.itemKind())
		}
	case "pull_request_review_comment":
		return ev.commentEvent(ev.PullRequest, "pull request")
	case "pull_request_review":
		if ev.Action == "submitted" && ev.Review != nil && ev.PullRequest != nil {
			state := strings.ReplaceAll(strings.ToLower(ev.Review.State), "_", " ")
			return WebhookEmbed{
				Title:       fmt.Sprintf("[%s] Pull request review submitted: #%d %s", repo, ev.PullRequest.Number, ev.PullRequest.Title),
				URL:         ev.Review.HTMLURL,
				Description: strings.TrimSpace(upperFirst(state) + "\n" + clip(ev.Review.Body, githubBodyRunes)),
			}, true
		}
	case "commit_comment":
		if ev.Action == "created" && ev.Comment != nil {
			return WebhookEmbed{
				Title:       fmt.Sprintf("[%s] New comment on commit `%s`", repo, shortSHA(ev.Comment.CommitID)),
				URL:         ev.Comment.HTMLURL,
				Description: clip(ev.Comment.Body, githubBodyRunes),
			}, true
		}
	case "release":
		if ev.Action == "published" && ev.Release != nil {
			name := ev.Release.Name
			if strings.TrimSpace(name) == "" {
				name = ev.Release.TagName
			}
			return WebhookEmbed{
				Title:       fmt.Sprintf("[%s] New release published: %s", repo, name),
				URL:         ev.Release.HTMLURL,
				Description: clip(ev.Release.Body, githubBodyRunes),
			}, true
		}
	case "create", "delete":
		if ev.RefType == "branch" || ev.RefType == "tag" {
			verb := "created"
			if event == "delete" {
				verb = "deleted"
			}
			return WebhookEmbed{Title: fmt.Sprintf("[%s] %s %s: %s", repo, upperFirst(ev.RefType), verb, ev.Ref)}, true
		}
	case "fork":
		if ev.Forkee != nil {
			return WebhookEmbed{Title: fmt.Sprintf("[%s] Fork created: %s", repo, ev.Forkee.FullName), URL: ev.Forkee.HTMLURL}, true
		}
	case "watch":
		if ev.Action == "started" {
			url := ""
			if ev.Repository != nil {
				url = ev.Repository.HTMLURL
			}
			return WebhookEmbed{Title: fmt.Sprintf("[%s] New star added", repo), URL: url}, true
		}
	}
	return WebhookEmbed{}, false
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
