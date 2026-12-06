package db

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// The db half of incoming webhooks: the webhook rows themselves, the one hidden
// account that owns every webhook message, and the post transaction that checks the
// token and writes the message in one step.

// MaxWebhooks bounds how many webhooks one server holds.
const MaxWebhooks = 100

// WebhookAccountName is the username of the hidden account that owns every webhook message.
const WebhookAccountName = "[webhook]"

var (
	// ErrWebhookNameTaken is returned when an ordinary account holds the name reserved for the webhook account.
	ErrWebhookNameTaken = errors.New("an existing account holds the name reserved for the webhook account")
	// ErrWebhookChannel is returned when a channel cannot hold webhook messages (missing, a voice channel, a
	// thread, a forum, a direct message, an archived channel or one still being imported).
	ErrWebhookChannel = errors.New("the channel cannot receive webhook messages")
	// ErrWebhookMoved is returned when a webhook changed channel between the caller's authentication and the
	// write; the webhook still exists, so the caller may authenticate again and retry.
	ErrWebhookMoved = errors.New("the webhook moved to another channel")
	// ErrWebhookAvatar is returned when the picture is not an unlinked image the actor uploaded.
	ErrWebhookAvatar = errors.New("the webhook picture is not an image the admin uploaded")
	// ErrWebhookLimit is returned when the server already holds MaxWebhooks webhooks.
	ErrWebhookLimit = errors.New("the server already holds the most webhooks it may")
)

// Webhook is one row of webhooks without its token hash, which never leaves the db package.
type Webhook struct {
	ID            int64
	ChannelID     int64
	ChannelName   string
	Name          string
	AvatarID      *string
	AllowEveryone bool
	CreatedBy     *int64
	CreatedAt     string
	LastUsedAt    *string
}

func webhookFromGen(id, channelID int64, channelName, name string, avatarID *string, allowEveryone int64, createdBy *int64, createdAt string, lastUsedAt *string) *Webhook {
	return &Webhook{
		ID: id, ChannelID: channelID, ChannelName: channelName, Name: name, AvatarID: avatarID,
		AllowEveryone: allowEveryone != 0, CreatedBy: createdBy, CreatedAt: createdAt, LastUsedAt: lastUsedAt,
	}
}

// NewWebhook describes a webhook CreateWebhook inserts.
type NewWebhook struct {
	ChannelID     int64
	Name          string
	AvatarID      *string
	TokenHash     []byte
	AllowEveryone bool
	CreatedBy     int64
}

// WebhookPatch is the change UpdateWebhook applies: a nil field keeps the stored value, which is read in the
// write transaction, so two patches of different fields cannot undo each other. ClearAvatar removes the
// picture (and wins over AvatarID); ActorID is the admin whose upload a new picture must be.
type WebhookPatch struct {
	ChannelID     *int64
	Name          *string
	AvatarID      *string
	ClearAvatar   bool
	AllowEveryone *bool
	ActorID       int64
}

// ListWebhooks returns every webhook, oldest first.
func (d *DB) ListWebhooks(ctx context.Context) ([]*Webhook, error) {
	rows, err := d.q.ListWebhooks(ctx)
	if err != nil {
		return nil, fmt.Errorf("ListWebhooks: %w", err)
	}
	out := make([]*Webhook, 0, len(rows))
	for i := range rows {
		r := &rows[i]
		out = append(out, webhookFromGen(r.ID, r.ChannelID, r.ChannelName, r.Name, r.AvatarID, r.AllowEveryone, r.CreatedBy, r.CreatedAt, r.LastUsedAt))
	}
	return out, nil
}

// GetWebhook returns the webhook with the given id, or (nil, nil).
func (d *DB) GetWebhook(ctx context.Context, id int64) (*Webhook, error) {
	return getWebhookWith(ctx, d.q, id)
}

func getWebhookWith(ctx context.Context, q *dbgen.Queries, id int64) (*Webhook, error) {
	r, err := q.GetWebhook(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("GetWebhook: %w", err)
	}
	return webhookFromGen(r.ID, r.ChannelID, r.ChannelName, r.Name, r.AvatarID, r.AllowEveryone, r.CreatedBy, r.CreatedAt, r.LastUsedAt), nil
}

// webhookChannelOK reports whether a channel can hold webhook messages: a top-level text or announcement
// channel that is neither archived nor still being imported.
func webhookChannelOK(ctx context.Context, tx *sql.Tx, channelID int64) (bool, error) {
	var chType string
	var archived, pending int64
	var parent *int64
	err := tx.QueryRowContext(ctx,
		`SELECT type, archived, import_pending, parent_channel_id FROM channels WHERE id = ?`, channelID,
	).Scan(&chType, &archived, &pending, &parent)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("webhook channel: %w", err)
	}
	return (chType == "text" || chType == "announcement") && archived == 0 && pending == 0 && parent == nil, nil
}

// webhookAvatarMIME is what a webhook picture may be, as sniffed when it was uploaded.
var webhookAvatarMIME = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true, "image/gif": true}

// checkWebhookAvatar accepts a picture that is the webhook's current one, or an image the actor uploaded that
// no message has claimed.
func checkWebhookAvatar(ctx context.Context, tx *sql.Tx, avatarID, current *string, actorID int64) error {
	if avatarID == nil || (current != nil && *current == *avatarID) {
		return nil
	}
	var mime string
	var uploader *int64
	var linked *int64
	err := tx.QueryRowContext(ctx,
		`SELECT mime_type, uploader_id, message_id FROM attachments WHERE id = ?`, *avatarID,
	).Scan(&mime, &uploader, &linked)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrWebhookAvatar
	}
	if err != nil {
		return fmt.Errorf("webhook avatar: %w", err)
	}
	if linked != nil || uploader == nil || *uploader != actorID || !webhookAvatarMIME[mime] {
		return ErrWebhookAvatar
	}
	return nil
}

// CreateWebhook inserts a webhook and returns it. ErrWebhookChannel, ErrWebhookAvatar and ErrWebhookLimit
// refuse in the same transaction as the insert.
func (d *DB) CreateWebhook(ctx context.Context, n NewWebhook) (*Webhook, error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("CreateWebhook begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	var count int64
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM webhooks`).Scan(&count); err != nil {
		return nil, fmt.Errorf("CreateWebhook count: %w", err)
	}
	if count >= MaxWebhooks {
		return nil, ErrWebhookLimit
	}
	if ok, err := webhookChannelOK(ctx, tx, n.ChannelID); err != nil || !ok {
		return nil, errors.Join(ErrWebhookChannel, err)
	}
	if err := checkWebhookAvatar(ctx, tx, n.AvatarID, nil, n.CreatedBy); err != nil {
		return nil, err
	}
	q := d.q.WithTx(tx)
	id, err := q.InsertWebhook(ctx, dbgen.InsertWebhookParams{
		ChannelID: n.ChannelID, Name: n.Name, AvatarID: n.AvatarID, TokenHash: n.TokenHash,
		AllowEveryone: b2i64(n.AllowEveryone), CreatedBy: &n.CreatedBy,
	})
	if err != nil {
		return nil, fmt.Errorf("CreateWebhook insert: %w", err)
	}
	if _, err := ensureWebhookAccountTx(ctx, q); err != nil {
		return nil, fmt.Errorf("CreateWebhook: %w", err)
	}
	w, err := getWebhookWith(ctx, q, id)
	if err != nil || w == nil {
		return nil, fmt.Errorf("CreateWebhook read back: %w", errors.Join(ErrNotFound, err))
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("CreateWebhook commit: %w", err)
	}
	return w, nil
}

// UpdateWebhook writes a webhook's new state and returns it; ErrNotFound when it is gone.
func (d *DB) UpdateWebhook(ctx context.Context, id int64, p WebhookPatch) (*Webhook, error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("UpdateWebhook begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	q := d.q.WithTx(tx)
	cur, err := getWebhookWith(ctx, q, id)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, ErrNotFound
	}
	next := *cur
	if p.ChannelID != nil {
		next.ChannelID = *p.ChannelID
	}
	if p.Name != nil {
		next.Name = *p.Name
	}
	if p.AllowEveryone != nil {
		next.AllowEveryone = *p.AllowEveryone
	}
	if p.ClearAvatar {
		next.AvatarID = nil
	} else if p.AvatarID != nil {
		next.AvatarID = p.AvatarID
	}
	if next.ChannelID != cur.ChannelID {
		if ok, err := webhookChannelOK(ctx, tx, next.ChannelID); err != nil || !ok {
			return nil, errors.Join(ErrWebhookChannel, err)
		}
	}
	if err := checkWebhookAvatar(ctx, tx, next.AvatarID, cur.AvatarID, p.ActorID); err != nil {
		return nil, err
	}
	if _, err := q.UpdateWebhook(ctx, dbgen.UpdateWebhookParams{
		ChannelID: next.ChannelID, Name: next.Name, AvatarID: next.AvatarID, AllowEveryone: b2i64(next.AllowEveryone), ID: id,
	}); err != nil {
		return nil, fmt.Errorf("UpdateWebhook: %w", err)
	}
	w, err := getWebhookWith(ctx, q, id)
	if err != nil || w == nil {
		return nil, fmt.Errorf("UpdateWebhook read back: %w", errors.Join(ErrNotFound, err))
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("UpdateWebhook commit: %w", err)
	}
	return w, nil
}

// RotateWebhookToken replaces a webhook's token hash; the old token stops working at once. ErrNotFound when
// the webhook is gone.
func (d *DB) RotateWebhookToken(ctx context.Context, id int64, tokenHash []byte) error {
	n, err := d.q.RotateWebhookToken(ctx, dbgen.RotateWebhookTokenParams{TokenHash: tokenHash, ID: id})
	if err != nil {
		return fmt.Errorf("RotateWebhookToken: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteWebhook removes a webhook; its messages stay. ErrNotFound when it is already gone.
func (d *DB) DeleteWebhook(ctx context.Context, id int64) error {
	n, err := d.q.DeleteWebhook(ctx, id)
	if err != nil {
		return fmt.Errorf("DeleteWebhook: %w", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// WebhookTarget is what a post needs of a webhook once its token has matched.
type WebhookTarget struct {
	ID            int64
	ChannelID     int64
	Name          string
	AvatarID      *string
	AllowEveryone bool
}

// tokenMatches compares a stored hash with a presented one in constant time.
func tokenMatches(stored, presented []byte) bool {
	return subtle.ConstantTimeCompare(stored, presented) == 1
}

// webhookTargetTx reads a webhook and checks the presented token hash; ErrNotFound for an unknown webhook and
// a wrong token alike.
func webhookTargetTx(ctx context.Context, tx *sql.Tx, id int64, tokenHash []byte) (*WebhookTarget, error) {
	var t WebhookTarget
	var stored []byte
	var everyone int64
	err := tx.QueryRowContext(ctx,
		`SELECT id, channel_id, name, avatar_id, allow_everyone, token_hash FROM webhooks WHERE id = ?`, id,
	).Scan(&t.ID, &t.ChannelID, &t.Name, &t.AvatarID, &everyone, &stored)
	if errors.Is(err, sql.ErrNoRows) {
		// Compare against a zero hash anyway, so a miss costs what a mismatch costs.
		tokenMatches(make([]byte, len(tokenHash)), tokenHash)
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("webhook lookup: %w", err)
	}
	if !tokenMatches(stored, tokenHash) {
		return nil, ErrNotFound
	}
	t.AllowEveryone = everyone != 0
	return &t, nil
}

// AuthenticateWebhook returns the webhook a token hash opens, or ErrNotFound. It is the read the service does
// before work that must not run for a stranger; CreateWebhookMessage checks again in its own transaction.
func (d *DB) AuthenticateWebhook(ctx context.Context, id int64, tokenHash []byte) (*WebhookTarget, error) {
	tx, err := d.reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, fmt.Errorf("AuthenticateWebhook begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // read-only
	t, err := webhookTargetTx(ctx, tx, id, tokenHash)
	if err != nil {
		return nil, err
	}
	return t, nil
}

// EnsureWebhookAccount returns the hidden webhook account's id, creating a 'webhook' users row with an
// unmatchable password on first use.
func (d *DB) EnsureWebhookAccount(ctx context.Context) (int64, error) {
	var id int64
	err := d.inWriteTx(ctx, "EnsureWebhookAccount", func(q *dbgen.Queries) error {
		var err error
		id, err = ensureWebhookAccountTx(ctx, q)
		return err
	})
	if err != nil {
		return 0, fmt.Errorf("EnsureWebhookAccount: %w", err)
	}
	return id, nil
}

func ensureWebhookAccountTx(ctx context.Context, q *dbgen.Queries) (int64, error) {
	id, err := q.GetWebhookAccountID(ctx)
	if err == nil {
		return id, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("webhook account: %w", err)
	}
	res, err := q.CreateWebhookAccount(ctx, WebhookAccountName)
	if err != nil {
		if IsUniqueConstraintError(err) {
			return 0, ErrWebhookNameTaken
		}
		return 0, fmt.Errorf("webhook account: %w", err)
	}
	if id, err = res.LastInsertId(); err != nil {
		return 0, fmt.Errorf("webhook account: %w", err)
	}
	if err := q.ClearUserRoles(ctx, id); err != nil {
		return 0, fmt.Errorf("webhook account roles: %w", err)
	}
	return id, nil
}

// WebhookPostParams is one post the transaction checks and writes. Name is the per-message display name
// override, "" for the webhook's own.
type WebhookPostParams struct {
	WebhookID int64
	TokenHash []byte
	// ChannelID is the channel the caller authenticated against and resolved its mentions for. The
	// transaction posts nothing when the webhook has moved since, so a message lands only in the channel its
	// mentions were resolved for.
	ChannelID        int64
	Name             string
	Content          string
	MentionedUserIDs []int64
	MentionedRoleIDs []int64
	// MentionsEveryone is what the content asked for; the transaction keeps it only while the webhook allows it.
	MentionsEveryone bool
}

// WebhookPost is a committed webhook message.
type WebhookPost struct {
	Message          *Message
	Target           *WebhookTarget
	AuthorName       string
	AccountID        int64
	MentionsEveryone bool
}

// CreateWebhookMessage checks the token and the channel and writes the message, its mentions and its byline
// in one writer transaction, so a webhook deleted or rotated first can never post. ErrNotFound for an unknown
// webhook or a wrong token, ErrWebhookMoved when the webhook changed channel after the caller authenticated,
// ErrWebhookChannel when the channel can no longer hold the message.
func (d *DB) CreateWebhookMessage(ctx context.Context, p WebhookPostParams) (*WebhookPost, error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("CreateWebhookMessage begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // a no-op after Commit
	target, err := webhookTargetTx(ctx, tx, p.WebhookID, p.TokenHash)
	if err != nil {
		return nil, err
	}
	if target.ChannelID != p.ChannelID {
		return nil, ErrWebhookMoved
	}
	if ok, err := webhookChannelOK(ctx, tx, target.ChannelID); err != nil || !ok {
		return nil, errors.Join(ErrWebhookChannel, err)
	}
	q := d.q.WithTx(tx)
	account, err := ensureWebhookAccountTx(ctx, q)
	if err != nil {
		return nil, fmt.Errorf("CreateWebhookMessage: %w", err)
	}
	everyone := p.MentionsEveryone && target.AllowEveryone
	name := p.Name
	if name == "" {
		name = target.Name
	}

	var m Message
	var deleted, pinned, ev int64
	if err := tx.QueryRowContext(ctx,
		`INSERT INTO messages (channel_id, user_id, content, mentions_everyone)
		 VALUES (?, ?, ?, ?)
		 RETURNING id, channel_id, user_id, content, reply_to, edited_at, deleted, pinned,
		           timestamp, mentions_everyone`,
		target.ChannelID, account, p.Content, b2i64(everyone),
	).Scan(&m.ID, &m.ChannelID, &m.UserID, &m.Content, &m.ReplyTo, &m.EditedAt,
		&deleted, &pinned, &m.Timestamp, &ev); err != nil {
		return nil, fmt.Errorf("CreateWebhookMessage insert: %w", err)
	}
	m.Deleted, m.Pinned, m.MentionsEveryone = deleted != 0, pinned != 0, ev != 0
	if err := insertAllMentionRows(ctx, tx, m.ID, p.MentionedUserIDs, 0, p.MentionedRoleIDs, false); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO message_webhook_authors (message_id, webhook_id, name, avatar_id) VALUES (?, ?, ?, ?)`,
		m.ID, target.ID, name, target.AvatarID); err != nil {
		return nil, fmt.Errorf("CreateWebhookMessage author: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE webhooks SET last_used_at = datetime('now') WHERE id = ?`, target.ID); err != nil {
		return nil, fmt.Errorf("CreateWebhookMessage last used: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("CreateWebhookMessage commit: %w", err)
	}
	return &WebhookPost{Message: &m, Target: target, AuthorName: name, AccountID: account, MentionsEveryone: everyone}, nil
}

// IsWebhookAvatarFile reports whether the attachment is a webhook's picture or sits on a webhook message's
// byline, which lets it be served to every member.
func (d *DB) IsWebhookAvatarFile(ctx context.Context, fileID string) (bool, error) {
	ok, err := d.qc.IsWebhookAvatarFile(ctx, &fileID)
	if err != nil {
		return false, fmt.Errorf("IsWebhookAvatarFile: %w", err)
	}
	return ok != nil && *ok, nil
}
