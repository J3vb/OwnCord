package service

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
)

// WebhookAllowedMentions is Discord's allowed_mentions: which mentions in a post may ping. It can only take
// pings away; @everyone and @here still need the webhook's own permission.
type WebhookAllowedMentions struct {
	Parse []string    `json:"parse"`
	Users []WebhookID `json:"users"`
	Roles []WebhookID `json:"roles"`
}

// WebhookID is an id a webhook caller sends, as a JSON string (Discord's style) or a number.
type WebhookID int64

// UnmarshalJSON accepts "123" and 123; anything else is an error.
func (id *WebhookID) UnmarshalJSON(b []byte) error {
	raw := bytes.Trim(b, `"`)
	n, err := strconv.ParseInt(string(raw), 10, 64)
	if err != nil {
		return fmt.Errorf("webhook id %q: %w", b, err)
	}
	*id = WebhookID(n)
	return nil
}

var _ json.Unmarshaler = (*WebhookID)(nil)

// keepListed returns the ids that are also in allowed, in their order.
func keepListed(ids []int64, allowed []WebhookID) []int64 {
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if slices.Contains(allowed, WebhookID(id)) {
			out = append(out, id)
		}
	}
	return out
}

// narrow drops the mentions a nil-safe allowed_mentions does not allow: @everyone/@here unless parse names
// "everyone", users unless parse names "users" or the user is listed, roles the same way.
func (a *WebhookAllowedMentions) narrow(set mentionSet) mentionSet {
	if a == nil {
		return set
	}
	if !slices.Contains(a.Parse, "everyone") {
		set.Everyone, set.HereOnly = false, false
	}
	if !slices.Contains(a.Parse, "users") {
		set.UserIDs = keepListed(set.UserIDs, a.Users)
	}
	if !slices.Contains(a.Parse, "roles") {
		set.RoleIDs = keepListed(set.RoleIDs, a.Roles)
	}
	return set
}
