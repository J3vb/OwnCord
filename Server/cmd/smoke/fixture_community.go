package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
)

// The community half of the fixture: a second account, messages from both accounts and the server's own
// name and welcome text. These rows are what every migration between two versions rewrites, so an upgrade
// that skips releases (2.5.0 straight to HEAD runs dozens of migrations in one boot) loses them first. The
// files half (attachment, backup, keys, config.yaml) is in fixture.go.

const (
	// fixtureMember registers through an invite the owner made, the way a friend joins.
	fixtureMember         = "rehearsal-member"
	fixtureMemberPassword = "rehearsal-member-passphrase" //nolint:gosec // throwaway account on a temp-dir server, deleted with it

	// The wizard writes these two into the settings table; they are what members see first.
	fixtureServerName = "Upgrade Rehearsal"
	fixtureMOTD       = "rehearsal fixture"
)

// fixtureSettings are the settings rows the rehearsal holds the server to, keyed as GET /admin/api/settings
// names them. Only rows the fixture wrote itself: a newer version may add or normalise others.
var fixtureSettings = map[string]string{
	"server_name": fixtureServerName,
	"motd":        fixtureMOTD,
}

// community is what populateCommunity made, in the form captureState reads back.
type community struct {
	memberToken string
	memberID    int64
	channelID   int64
	// messages maps a message id to "author: content", the form captureMessages produces.
	messages map[string]string
}

// populateCommunity registers the member with a fresh invite and posts one message as each account in the
// install's first text channel, over the WebSocket the apps use (there is no REST route for sending).
func populateCommunity(baseURL, ownerToken string) (community, error) {
	invite, err := createInvite(baseURL, ownerToken)
	if err != nil {
		return community{}, err
	}
	memberToken, memberID, err := registerAccount(baseURL, invite, fixtureMember, fixtureMemberPassword)
	if err != nil {
		return community{}, err
	}
	channel, err := pickChannel(ownerToken, "text")
	if err != nil {
		return community{}, err
	}
	c := community{memberToken: memberToken, memberID: memberID, channelID: channel.ID, messages: map[string]string{}}
	for _, post := range []struct{ token, author, content string }{
		{ownerToken, fixtureUser, "rehearsal message from the owner"},
		{memberToken, fixtureMember, "rehearsal message from the member"},
	} {
		id, err := postMessage(post.token, channel.ID, post.content)
		if err != nil {
			return community{}, fmt.Errorf("posting as %s: %w", post.author, err)
		}
		c.messages[id] = post.author + ": " + post.content
	}
	return c, nil
}

// postMessage sends one chat message and returns the id the server acknowledged it under.
func postMessage(token string, channelID int64, content string) (string, error) {
	w, err := dialWS(token)
	if err != nil {
		return "", err
	}
	defer w.close()
	frame, err := w.chatSend(channelID, content)
	if err != nil {
		return "", err
	}
	if err := wantOK(frame, "chat_send_ok"); err != nil {
		return "", err
	}
	var ok struct {
		MessageID int64 `json:"message_id"`
	}
	if err := json.Unmarshal(frame.Payload, &ok); err != nil {
		return "", fmt.Errorf("decoding chat_send_ok: %w", err)
	}
	if ok.MessageID == 0 {
		return "", errors.New("chat_send_ok carried no message id")
	}
	return strconv.FormatInt(ok.MessageID, 10), nil
}

// captureMessages reads the channel's latest messages back as id -> "author: content". Read with the
// pre-upgrade owner session, so a schema change that loses the author join or the content shows as a
// changed message, not a missing one.
func captureMessages(baseURL, token string, channelID int64) (map[string]string, error) {
	var resp struct {
		Messages []struct {
			ID      int64  `json:"id"`
			Content string `json:"content"`
			User    struct {
				Username string `json:"username"`
			} `json:"user"`
		} `json:"messages"`
	}
	url := fmt.Sprintf("%s/api/v1/channels/%d/messages?limit=100", baseURL, channelID)
	if err := request(http.MethodGet, url, token, "", nil, http.StatusOK, &resp); err != nil {
		return nil, fmt.Errorf("listing messages: %w", err)
	}
	out := make(map[string]string, len(resp.Messages))
	for _, m := range resp.Messages {
		out[strconv.FormatInt(m.ID, 10)] = m.User.Username + ": " + m.Content
	}
	return out, nil
}

// captureSettings reads the fixtureSettings rows back. A row the server no longer reports is left out, so
// compare names it as gone.
func captureSettings(baseURL, token string) (map[string]string, error) {
	var all map[string]any
	if err := request(http.MethodGet, baseURL+"/admin/api/settings", token, "", nil, http.StatusOK, &all); err != nil {
		return nil, fmt.Errorf("reading settings: %w", err)
	}
	out := make(map[string]string, len(fixtureSettings))
	for key := range fixtureSettings {
		if v, ok := all[key]; ok {
			out[key] = fmt.Sprint(v)
		}
	}
	return out, nil
}

// signInStillWorks is sign-in the way a member does it after an upgrade: username and password, no stored
// session. The old version hashed these passwords, so this is the check that a newer password scheme still
// accepts them. Both accounts, because the owner went through the wizard and the member through an invite.
func signInStillWorks(baseURL string, f fixture) error {
	problems := make([]error, 0, 2)
	for _, account := range []struct {
		name, password, sessionToken string
	}{
		{fixtureUser, fixturePassword, f.token},
		{fixtureMember, fixtureMemberPassword, f.memberToken},
	} {
		if err := sessionAuthenticatesAs(baseURL, account.sessionToken, account.name); err != nil {
			problems = append(problems, fmt.Errorf("the pre-upgrade session of %s: %w", account.name, err))
		}
		in, err := passwordSignIn(account.name, account.password)
		switch {
		case err != nil:
			problems = append(problems, fmt.Errorf("signing in as %s: %w", account.name, err))
		case in.status != http.StatusOK || in.token == "":
			problems = append(problems, fmt.Errorf("signing in as %s with the pre-upgrade password: got status %d", account.name, in.status))
		case in.requires2FA:
			problems = append(problems, fmt.Errorf("signing in as %s asked for a second factor the fixture never enrolled", account.name))
		default:
			if err := sessionAuthenticatesAs(baseURL, in.token, account.name); err != nil {
				problems = append(problems, fmt.Errorf("the fresh session of %s: %w", account.name, err))
			}
		}
	}
	return errors.Join(problems...)
}

// sessionAuthenticatesAs asserts a token resolves to the named account. A fresh database would 401 the old
// token; a mixed-up user table would name somebody else.
func sessionAuthenticatesAs(baseURL, token, username string) error {
	var me struct {
		Username string `json:"username"`
	}
	if err := request(http.MethodGet, baseURL+"/api/v1/auth/me", token, "", nil, http.StatusOK, &me); err != nil {
		return fmt.Errorf("no longer authenticates: %w", err)
	}
	if me.Username != username {
		return fmt.Errorf("authenticates as %q, want %q", me.Username, username)
	}
	return nil
}
