package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// WebhookStore is the slice of the database the webhook routes and posts use beyond Store; declared here so
// Store, whose size is pinned, does not grow.
type WebhookStore interface {
	db.Auditor
	ListWebhooks(ctx context.Context) ([]*db.Webhook, error)
	GetWebhook(ctx context.Context, id int64) (*db.Webhook, error)
	CreateWebhook(ctx context.Context, n db.NewWebhook) (*db.Webhook, error)
	UpdateWebhook(ctx context.Context, id int64, p db.WebhookPatch) (*db.Webhook, error)
	RotateWebhookToken(ctx context.Context, id int64, tokenHash []byte) error
	DeleteWebhook(ctx context.Context, id int64) error
	AuthenticateWebhook(ctx context.Context, id int64, tokenHash []byte) (*db.WebhookTarget, error)
	CreateWebhookMessage(ctx context.Context, p db.WebhookPostParams) (*db.WebhookPost, error)
	GetWebhookMessage(ctx context.Context, webhookID int64, tokenHash []byte, msgID int64) (*db.WebhookMessage, error)
	EditWebhookMessage(ctx context.Context, p db.WebhookEditParams) (*db.WebhookMessage, error)
	DeleteWebhookMessage(ctx context.Context, webhookID int64, tokenHash []byte, msgID int64) error
	EnsureWebhookAccount(ctx context.Context) (int64, error)
}

var _ WebhookStore = (*db.DB)(nil)

const (
	// MaxWebhookNameLen bounds a webhook's name and a per-message name, in characters.
	MaxWebhookNameLen = 32
	webhookTokenBytes = 32
)

// WebhookAuthor is the byline of a webhook message; the ws transport depends on service, not db.
type WebhookAuthor = db.WebhookAuthor

// WebhookAccountName is the username of the hidden account that owns webhook messages.
const WebhookAccountName = db.WebhookAccountName

// WebhookView is a webhook as the admin API shows it; the token is never part of it.
type WebhookView struct {
	ID            int64   `json:"id"`
	ChannelID     int64   `json:"channel_id"`
	ChannelName   string  `json:"channel_name"`
	Name          string  `json:"name"`
	AvatarID      *string `json:"avatar_id"`
	AvatarURL     *string `json:"avatar_url"`
	AllowEveryone bool    `json:"allow_everyone"`
	CreatedBy     *int64  `json:"created_by"`
	CreatedAt     string  `json:"created_at"`
	LastUsedAt    *string `json:"last_used_at"`
}

func webhookView(w *db.Webhook) *WebhookView {
	v := &WebhookView{
		ID: w.ID, ChannelID: w.ChannelID, ChannelName: w.ChannelName, Name: w.Name, AvatarID: w.AvatarID,
		AllowEveryone: w.AllowEveryone, CreatedBy: w.CreatedBy, CreatedAt: w.CreatedAt, LastUsedAt: w.LastUsedAt,
	}
	if w.AvatarID != nil {
		u := AvatarFileURL(*w.AvatarID)
		v.AvatarURL = &u
	}
	return v
}

// WebhookInput is a new webhook's settings.
type WebhookInput struct {
	ChannelID     int64
	Name          string
	AvatarID      string
	AllowEveryone bool
}

// WebhookUpdate changes a webhook; a nil field is kept and an empty AvatarID removes the picture.
type WebhookUpdate struct {
	ChannelID     *int64
	Name          *string
	AvatarID      *string
	AllowEveryone *bool
}

// WebhookService owns incoming webhooks: who creates them, their tokens, and what a post becomes. The admin
// routes gate on MANAGE_SERVER before calling in; the public post route is gated by the token alone.
type WebhookService struct {
	st       WebhookStore
	msgs     *MessageService
	notifier WebhookNotifier
	limits   *webhookLimiter
	account  atomic.Int64
}

// NewWebhookService creates a WebhookService; msgs resolves a post's mentions and raises its badges.
func NewWebhookService(st WebhookStore, msgs *MessageService) *WebhookService {
	return &WebhookService{st: st, msgs: msgs, limits: newWebhookLimiter()}
}

// SetNotifier installs the live delivery, once by the composition root before the hub runs; without it a post
// is stored and reaches clients when they next read the channel.
func (s *WebhookService) SetNotifier(n WebhookNotifier) { s.notifier = n }

// HashWebhookToken is the stored form of a webhook token.
func HashWebhookToken(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func newWebhookToken() (token string, hash []byte, err error) {
	buf := make([]byte, webhookTokenBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", nil, fmt.Errorf("%w: webhook token: %w", ErrInternal, err)
	}
	token = base64.RawURLEncoding.EncodeToString(buf)
	return token, HashWebhookToken(token), nil
}

// cleanWebhookName canonicalizes a name the way display names are: markup stripped, runs of space collapsed,
// visible characters only. Empty after cleaning is an error here; callers that fall back check first.
func cleanWebhookName(raw string) (string, error) {
	if len(raw) > MaxWebhookNameLen*16 {
		return "", fmt.Errorf("%w: name must be at most %d characters", ErrBadRequest, MaxWebhookNameLen)
	}
	text, err := SanitizeText(raw)
	if err != nil {
		return "", fmt.Errorf("webhook name: %w", err)
	}
	name := strings.Join(strings.Fields(text), " ")
	if name == "" {
		return "", fmt.Errorf("%w: name is required", ErrBadRequest)
	}
	if utf8.RuneCountInString(name) > MaxWebhookNameLen {
		return "", fmt.Errorf("%w: name must be at most %d characters", ErrBadRequest, MaxWebhookNameLen)
	}
	if err := auth.ValidateVisibleText(name); err != nil {
		return "", fmt.Errorf("%w: name %w", ErrBadRequest, err)
	}
	return name, nil
}

func webhookStoreError(err error, op string) error {
	switch {
	case errors.Is(err, db.ErrNotFound):
		return fmt.Errorf("%w: webhook not found", ErrNotFound)
	case errors.Is(err, db.ErrWebhookChannel):
		return fmt.Errorf("%w: choose a text channel that is not archived", ErrBadRequest)
	case errors.Is(err, db.ErrWebhookAvatar):
		return fmt.Errorf("%w: the picture must be an image you just uploaded", ErrBadRequest)
	case errors.Is(err, db.ErrWebhookLimit):
		return fmt.Errorf("%w: the server already has %d webhooks", ErrConflict, db.MaxWebhooks)
	case errors.Is(err, db.ErrWebhookNameTaken):
		return fmt.Errorf("%w: an account already uses the name %q, which webhooks need for their messages; rename that account, then try again",
			ErrConflict, db.WebhookAccountName)
	}
	return fmt.Errorf("%w: %s: %w", ErrInternal, op, err)
}

// List returns every webhook, oldest first.
func (s *WebhookService) List(ctx context.Context) ([]*WebhookView, error) {
	list, err := s.st.ListWebhooks(ctx)
	if err != nil {
		return nil, webhookStoreError(err, "list webhooks")
	}
	out := make([]*WebhookView, 0, len(list))
	for _, w := range list {
		out = append(out, webhookView(w))
	}
	return out, nil
}

// Create makes a webhook and returns it with its token, which is shown once and never stored.
func (s *WebhookService) Create(ctx context.Context, actorID int64, in WebhookInput) (*WebhookView, string, error) {
	name, err := cleanWebhookName(in.Name)
	if err != nil {
		return nil, "", err
	}
	token, hash, err := newWebhookToken()
	if err != nil {
		return nil, "", err
	}
	n := db.NewWebhook{ChannelID: in.ChannelID, Name: name, TokenHash: hash, AllowEveryone: in.AllowEveryone, CreatedBy: actorID}
	if in.AvatarID != "" {
		n.AvatarID = &in.AvatarID
	}
	w, err := s.st.CreateWebhook(ctx, n)
	if err != nil {
		return nil, "", webhookStoreError(err, "create webhook")
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "webhook_create", "webhook", w.ID,
		fmt.Sprintf("created webhook %q in %q", w.Name, w.ChannelName))
	return webhookView(w), token, nil
}

// Update changes a webhook's name, channel, picture or @everyone flag.
func (s *WebhookService) Update(ctx context.Context, actorID, id int64, in WebhookUpdate) (*WebhookView, error) {
	p := db.WebhookPatch{ChannelID: in.ChannelID, AllowEveryone: in.AllowEveryone, ActorID: actorID}
	if in.Name != nil {
		name, err := cleanWebhookName(*in.Name)
		if err != nil {
			return nil, err
		}
		p.Name = &name
	}
	if in.AvatarID != nil {
		if *in.AvatarID == "" {
			p.ClearAvatar = true
		} else {
			p.AvatarID = in.AvatarID
		}
	}
	w, err := s.st.UpdateWebhook(ctx, id, p)
	if err != nil {
		return nil, webhookStoreError(err, "update webhook")
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "webhook_update", "webhook", w.ID,
		fmt.Sprintf("updated webhook %q in %q", w.Name, w.ChannelName))
	return webhookView(w), nil
}

// Rotate gives a webhook a new token and returns it; the old one stops working at once.
func (s *WebhookService) Rotate(ctx context.Context, actorID, id int64) (string, error) {
	token, hash, err := newWebhookToken()
	if err != nil {
		return "", err
	}
	if err := s.st.RotateWebhookToken(ctx, id, hash); err != nil {
		return "", webhookStoreError(err, "rotate webhook")
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "webhook_rotate", "webhook", id, "rotated a webhook token")
	return token, nil
}

// Delete removes a webhook; the messages it posted stay.
func (s *WebhookService) Delete(ctx context.Context, actorID, id int64) error {
	cur, _ := s.st.GetWebhook(ctx, id)
	if err := s.st.DeleteWebhook(ctx, id); err != nil {
		return webhookStoreError(err, "delete webhook")
	}
	s.limits.forget(id)
	detail := "deleted a webhook"
	if cur != nil {
		detail = fmt.Sprintf("deleted webhook %q", cur.Name)
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "webhook_delete", "webhook", id, detail)
	return nil
}
