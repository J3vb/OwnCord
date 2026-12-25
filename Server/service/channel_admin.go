package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// Channel name, topic and category share one contract across every writer: bounds count
// runes on the cleaned value, never bytes, and values go through cleanTextBounded like
// every other sidebar-rendered free-text field.

const (
	// MaxChannelNameLen bounds channels.name; matches MaxGroupDMNameLen (dm.go), same sidebar row.
	MaxChannelNameLen = 100
	// MaxChannelTopicLen bounds channels.topic, matching the client edit modal's cap.
	MaxChannelTopicLen = 1024
	// MaxChannelCategoryLen bounds a category name (sidebar group header).
	MaxChannelCategoryLen = 100
)

// validChannelTypes is the set of types a create may name; a category constrains nothing (display only).
var validChannelTypes = []string{"text", "voice", "announcement", "forum"}

// ChannelMeta is the cleaned name/topic/category triple every channel write uses.
type ChannelMeta struct {
	Name     string
	Topic    string
	Category string
}

func cleanChannelMeta(name, topic, category string) (ChannelMeta, error) {
	cleanName, err := cleanChannelField(name, MaxChannelNameLen, "name")
	if err != nil {
		return ChannelMeta{}, err
	}
	if cleanName == "" {
		return ChannelMeta{}, fmt.Errorf("name is required%.0w", ErrBadRequest)
	}
	cleanTopic, err := cleanChannelField(topic, MaxChannelTopicLen, "topic")
	if err != nil {
		return ChannelMeta{}, err
	}
	cleanCategory, err := cleanChannelField(category, MaxChannelCategoryLen, "category")
	if err != nil {
		return ChannelMeta{}, err
	}
	return ChannelMeta{Name: cleanName, Topic: cleanTopic, Category: cleanCategory}, nil
}

// cleanChannelField is cleanTextBounded with a prefix-free error: the sentinel is
// wrapped with %.0w so "bad request: ..." stays out of the admin UI.
func cleanChannelField(v string, maxRunes int, field string) (string, error) {
	cleaned, err := cleanTextBounded(v, maxRunes, field)
	if err != nil {
		return "", fmt.Errorf("%s must be at most %d characters%.0w", field, maxRunes, ErrBadRequest)
	}
	return cleaned, nil
}

// ResolveGuildChannel is the single admin-surface channel lookup: a missing channel and a
// DM both answer ErrNotFound (anything else would confirm which ids are private
// conversations). A thread answers ErrBadRequest.
func (s *ChannelService) ResolveGuildChannel(ctx context.Context, id int64) (*db.Channel, error) {
	if id <= 0 {
		return nil, fmt.Errorf("invalid channel id%.0w", ErrBadRequest)
	}
	ch, err := s.st.GetChannel(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to fetch channel: %w", ErrInternal, err)
	}
	if ch == nil || ch.Type == "dm" {
		return nil, fmt.Errorf("%w: channel not found", ErrNotFound)
	}
	if ch.IsThread() {
		return nil, fmt.Errorf("%w", errThreadNotAdminChannel)
	}
	return ch, nil
}

// errThreadNotAdminChannel refuses a thread id on the admin surface: a thread takes
// permissions, NSFW, archive and retention from its parent, so an override, edit or
// delete keyed by a thread id would be ignored or bypass the thread rules.
var errThreadNotAdminChannel = fmt.Errorf("a thread is managed through its parent channel%.0w", ErrBadRequest)

// AdminChannelCreate carries a create request's raw fields; the service cleans them.
type AdminChannelCreate struct {
	Name string
	Type string
	// CategoryID places the channel in that category (0 = none); must exist, wins over Category.
	CategoryID int64
	// Category is the legacy free-text category: matched ignoring case, created when
	// missing, empty means none. Ignored when CategoryID is set.
	Category string
	Topic    string
	Position int
	// DefaultNotificationLevel is the level members' apps use when the member chose none: "all",
	// "mentions", or "" to follow the server default.
	DefaultNotificationLevel string
}

// AdminListChannels lists guild channels only (ListChannels leaves DM rows out, so ids and group names never
// reach a MANAGE_CHANNELS holder).
func (s *ChannelService) AdminListChannels(ctx context.Context) ([]db.Channel, error) {
	channels, err := s.st.ListChannels(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to list channels: %w", ErrInternal, err)
	}
	return channels, nil
}

// AdminCreateChannel validates, persists, audits and returns the committed row, re-read on
// an uncancellable tail. The second result is the category list, non-nil only when this
// create made a category through the legacy string (the handler owes managers a
// channel_categories frame).
func (s *ChannelService) AdminCreateChannel(ctx context.Context, actorID int64, req AdminChannelCreate, postCommitHook func()) (*db.Channel, []db.ChannelCategory, error) {
	if req.Type == "" {
		req.Type = "text"
	}
	if !slices.Contains(validChannelTypes, req.Type) {
		return nil, nil, fmt.Errorf("type must be one of text, voice, announcement, forum%.0w", ErrBadRequest)
	}
	// category_id wins over the legacy string, so the string is not looked at when an id is sent.
	legacyText := req.Category
	if req.CategoryID != 0 {
		legacyText = ""
	}
	meta, err := cleanChannelMeta(req.Name, req.Topic, legacyText)
	if err != nil {
		return nil, nil, err
	}
	level, err := NormalizeDefaultNotificationLevel("default_notification_level", req.DefaultNotificationLevel)
	if err != nil {
		return nil, nil, err
	}
	req.DefaultNotificationLevel = level
	var legacy *string
	if req.CategoryID == 0 {
		legacy = &req.Category
	}
	target, err := s.resolveCategoryTarget(ctx, req.CategoryID, legacy)
	if err != nil {
		return nil, nil, err
	}
	if !target.fresh {
		if err := s.requireChannelNameFree(ctx, meta.Name, req.Type, target.id, 0); err != nil {
			return nil, nil, err
		}
	}

	id, createdCat, err := s.createChannelRow(ctx, meta, req, target)
	if err != nil {
		return nil, nil, err
	}

	tail := context.WithoutCancel(ctx)
	if postCommitHook != nil {
		postCommitHook()
	}
	ch, err := s.st.GetChannel(tail, id)
	if err != nil || ch == nil {
		return nil, nil, fmt.Errorf("%w: failed to fetch created channel: %w", ErrInternal, err)
	}
	// A channel created in a category starts as a copy of its template: drop affected
	// members' cached permissions before the broadcast so visibility resolves afresh.
	s.invalidatePermEffect(s.templateEffect(tail, ch.CategoryID))
	slog.Info("channel created", "actor_id", actorID, "channel", meta.Name, "type", req.Type)
	db.WriteAudit(tail, s.st, actorID, "channel_create", "channel", id,
		fmt.Sprintf("created #%s (%s)%s", meta.Name, req.Type, notificationAuditSuffix("", req.DefaultNotificationLevel)))
	return ch, s.auditCreatedCategory(tail, actorID, createdCat), nil
}

// createChannelRow persists a new channel. A named category goes through
// CategoryStore.CreateChannelIn so resolve-or-create and insert share one transaction.
// created is the id of a category the write made (0 if none).
func (s *ChannelService) createChannelRow(ctx context.Context, meta ChannelMeta, req AdminChannelCreate, target categoryTarget) (id, created int64, err error) {
	if req.DefaultNotificationLevel == "" && target.id == 0 && target.name == nil {
		id, err = s.st.AdminCreateChannel(ctx, meta.Name, req.Type, "", meta.Topic, req.Position)
		if err != nil {
			return 0, 0, fmt.Errorf("%w: failed to create channel: %w", ErrInternal, err)
		}
		return id, 0, nil
	}
	if req.DefaultNotificationLevel == "" && target.name != nil && *target.name == "" {
		id, err = s.st.AdminCreateChannel(ctx, meta.Name, req.Type, "", meta.Topic, req.Position)
		if err != nil {
			return 0, 0, fmt.Errorf("%w: failed to create channel: %w", ErrInternal, err)
		}
		return id, 0, nil
	}
	cs, err := s.categoryStore()
	if err != nil {
		return 0, 0, err
	}
	nc := db.NewChannel{Name: meta.Name, Type: req.Type, Topic: meta.Topic, Position: req.Position, CreatedCategory: &created,
		DefaultNotificationLevel: req.DefaultNotificationLevel}
	if target.name != nil {
		nc.CategoryName = *target.name
	} else {
		nc.CategoryID = target.id
	}
	id, err = cs.CreateChannelIn(ctx, nc)
	switch {
	case errors.Is(err, db.ErrNotFound):
		return 0, 0, fmt.Errorf("category_id does not exist%.0w", ErrBadRequest)
	case err != nil:
		return 0, 0, fmt.Errorf("%w: failed to create channel: %w", ErrInternal, err)
	}
	return id, created, nil
}

// requireChannelNameFree refuses (ErrConflict) a name another channel of the same type in
// the same category (0 = uncategorized) has, ignoring case. selfID is the channel being
// renamed (0 on create). A check, not a constraint: existing duplicates are left alone.
func (s *ChannelService) requireChannelNameFree(ctx context.Context, name, chType string, categoryID, selfID int64) error {
	channels, err := s.st.ListChannels(ctx)
	if err != nil {
		return fmt.Errorf("%w: failed to list channels: %w", ErrInternal, err)
	}
	for i := range channels {
		c := &channels[i]
		if c.ID != selfID && c.Type == chType && c.CategoryID == categoryID && sameChannelName(c.Name, name) {
			return fmt.Errorf("a %s channel named %q already exists in this category%.0w", chType, c.Name, ErrConflict)
		}
	}
	return nil
}

// sameChannelName reports whether two channel names count as the same in a category: compared as seen
// (auth.VisibleNameKey), ignoring case, so a name that differs only by characters nobody can see is taken.
func sameChannelName(a, b string) bool {
	return strings.EqualFold(auth.VisibleNameKey(a), auth.VisibleNameKey(b))
}

// channelWriteError turns a failed channel write into the caller's error, nil when it
// succeeded. refused is the sync guard's own refusal, which wins over the write error
// it caused.
func channelWriteError(writeErr, refused error, chType string) error {
	switch {
	case writeErr == nil:
		return nil
	case refused != nil:
		return refused
	case errors.Is(writeErr, db.ErrNotFound):
		return fmt.Errorf("category_id does not exist%.0w", ErrBadRequest)
	case errors.Is(writeErr, db.ErrUncategorized):
		return fmt.Errorf("channel has no category to sync with%.0w", ErrBadRequest)
	case errors.Is(writeErr, db.ErrChannelNameTaken):
		return fmt.Errorf("another edit changed this channel, and a %s channel with its name already exists in that category%.0w", chType, ErrConflict)
	default:
		return fmt.Errorf("%w: failed to update channel: %w", ErrInternal, writeErr)
	}
}

// AdminChannelUpdate is a full update pre-filled by the handler from the existing row so a partial PATCH is
// safe.
type AdminChannelUpdate struct {
	Name  string
	Topic string
	// CategoryID is the category the channel ends up in (0 = none); must exist, wins over
	// Category. Category, when non-nil and CategoryID is 0, is the legacy free-text category
	// (created when missing, empty means none).
	CategoryID int64
	Category   *string
	// KeepCategory marks CategoryID as the channel's own current category, carried forward
	// because the request named none; if deleted meanwhile the channel becomes uncategorized
	// instead of failing.
	KeepCategory  bool
	SlowMode      int
	Position      int
	Archived      bool
	NSFW          bool
	VoiceMaxUsers int
	VoiceMaxVideo int
	// DefaultNotificationLevel is "all", "mentions", or "" to follow the server default.
	DefaultNotificationLevel string
	// TextChat is a voice channel's chat choice: "on", "off", or "" to follow the server switch. Any other
	// value, or "on"/"off" on a channel that is not a voice channel, is ErrBadRequest.
	TextChat string
	// SyncPermissions replaces the channel's overrides with the template of its resulting
	// category and marks it synced, in the update's transaction. Needs an existing category
	// (ErrBadRequest) and ActorRole; ErrForbidden when the actor could not have written the
	// rows touched. Without it a move keeps the overrides and unsyncs.
	SyncPermissions bool
	ActorRole       *db.Role
	// Password sets, changes or removes a voice channel's password: nil leaves it, "" removes
	// it, else the new one. Any value on a non-voice channel is ErrBadRequest.
	Password *string
	// Before, when non-nil, receives the row as the write replaced it, so the caller
	// can compare it with the result even when another edit landed after it read
	// its snapshot.
	Before *db.Channel
}

// AdminUpdateChannel validates, persists, audits and returns the row read on the
// uncancellable tail; the caller fans out visibility changes from the before/after pair.
// The second result is the category list, non-nil only when the update created a category.
func (s *ChannelService) AdminUpdateChannel(ctx context.Context, actorID int64, existing *db.Channel, req AdminChannelUpdate, postCommitHook func()) (*db.Channel, []db.ChannelCategory, error) {
	meta, err := cleanChannelMeta(req.Name, req.Topic, "")
	if err != nil {
		return nil, nil, err
	}
	var legacy *string
	if req.CategoryID == 0 {
		legacy = req.Category
	}
	target, err := s.resolveUpdateTarget(ctx, req, legacy)
	if err != nil {
		return nil, nil, err
	}
	pwChange, err := validateChannelUpdate(existing, req)
	if err != nil {
		return nil, nil, err
	}
	level, err := NormalizeDefaultNotificationLevel("default_notification_level", req.DefaultNotificationLevel)
	if err != nil {
		return nil, nil, err
	}
	textChat, err := NormalizeTextChat("text_chat", req.TextChat)
	if err != nil {
		return nil, nil, err
	}
	if textChat != "" && existing.Type != "voice" {
		return nil, nil, fmt.Errorf("text_chat applies to voice channels only%.0w", ErrBadRequest)
	}
	if !target.fresh && (!strings.EqualFold(meta.Name, existing.Name) || target.id != existing.CategoryID) {
		if err := s.requireChannelNameFree(ctx, meta.Name, existing.Type, target.id, existing.ID); err != nil {
			return nil, nil, err
		}
	}

	var createdCat int64
	var refused error
	var syncPlan db.ChannelSyncPlan
	update := db.ChannelUpdate{
		Password:                 pwChange,
		Name:                     meta.Name,
		Topic:                    meta.Topic,
		CategoryID:               target.id,
		CategoryName:             target.name,
		CategoryIfExists:         req.KeepCategory && req.Category == nil,
		CreatedCategory:          &createdCat,
		SlowMode:                 req.SlowMode,
		Position:                 req.Position,
		Archived:                 req.Archived,
		NSFW:                     req.NSFW,
		VoiceMaxUsers:            req.VoiceMaxUsers,
		VoiceMaxVideo:            req.VoiceMaxVideo,
		DefaultNotificationLevel: level,
		TextChat:                 textChat,
		SyncPlan:                 &syncPlan,
		// The request was built from existing: fields it leaves as they were there
		// keep whatever a concurrent edit stored since.
		Base:   existing,
		Before: req.Before,
	}
	if err := s.prepareUpdateSync(ctx, actorID, req, existing.ID, target.id, &update, &refused); err != nil {
		return nil, nil, err
	}
	// The write deletes the channel's standing acknowledgements in the SAME transaction
	// whenever the row it writes is unlabelled, so a later re-label re-prompts everyone.
	// Keyed on the RESULTING flag, not a 1-to-0 transition from the stale `existing`
	// snapshot, which a concurrent edit could leave pointing at a DIFFERENT labelling.
	if err := channelWriteError(s.st.AdminUpdateChannel(ctx, existing.ID, update), refused, existing.Type); err != nil {
		return nil, nil, err
	}

	tail := context.WithoutCancel(ctx)
	if postCommitHook != nil {
		postCommitHook()
	}
	syncEffect := s.afterUpdateSync(tail, actorID, existing, req, syncPlan)
	updated, getErr := s.st.GetChannel(tail, existing.ID)
	// Log and audit the row actually written, which a concurrent edit may have
	// settled differently from the request; the request's values stand in only
	// when the row cannot be read back.
	name, nsfw := writtenNameAndNSFW(updated, meta.Name, req.NSFW)
	slog.Info("channel updated", "actor_id", actorID, "channel_id", existing.ID, "name", name, "nsfw", nsfw)
	db.WriteAudit(tail, s.st, actorID, "channel_update", "channel", existing.ID,
		fmt.Sprintf("updated #%s%s%s", name, nsfwAuditSuffix(existing.NSFW, nsfw),
			passwordAuditSuffix(existing.JoinLocked, pwChange)+notificationAuditSuffix(existing.DefaultNotificationLevel, writtenNotificationLevel(updated, level))+
				textChatAuditSuffix(existing.TextChat, writtenTextChat(updated, textChat))))

	if getErr != nil || updated == nil {
		return nil, nil, fmt.Errorf("%w: failed to fetch updated channel: %w", ErrInternal, getErr)
	}
	// A sync replaced override rows: re-derive the audience from the post-sync rows.
	s.notifyAudienceIf(syncEffect.Applied, updated)
	return updated, s.auditCreatedCategory(tail, actorID, createdCat), nil
}

// AdminDeleteChannel owns the delete ordering: archive, the caller's voice eviction, then
// the row delete on an uncancellable tail.
//   - Archive BEFORE evicting: CleanupVoiceForChannel snapshots participants once, so a
//     racing voice_join could insert a voice_states row after the snapshot, orphaning that
//     joiner's hub state and LiveKit session. archived=1 makes voice_join refuse it: its
//     precheck before the row, and its re-read after the row commits, which rolls back a
//     join that passed the precheck before the archive.
//   - Evict BEFORE deleting: the FK cascade wipes the rows the cleanup reads.
//   - Delete on the tail: a disconnect must not leave the channel silently archived.
//
// evictVoice is the hub's CleanupVoiceForChannel (nil in hub-less tests). If the delete
// fails after the archive committed, the archived row is returned with the error.
func (s *ChannelService) AdminDeleteChannel(ctx context.Context, actorID int64, existing *db.Channel, evictVoice func(channelID int64)) (archivedRow *db.Channel, err error) {
	archivedRow, err = s.deleteChannelOrdered(ctx, existing, evictVoice)
	if err != nil {
		return archivedRow, err
	}
	delCtx := context.WithoutCancel(ctx)
	slog.Warn("channel deleted", "actor_id", actorID, "channel_id", existing.ID, "name", existing.Name)
	db.WriteAudit(delCtx, s.st, actorID, "channel_delete", "channel", existing.ID,
		fmt.Sprintf("deleted #%s", existing.Name))
	return nil, nil
}

// deleteChannelOrdered archives existing, runs evictVoice, then deletes the row on an
// uncancellable tail (AdminDeleteChannel explains the order). If the delete fails after
// the archive committed, the archived row is returned with the error.
func (s *ChannelService) deleteChannelOrdered(ctx context.Context, existing *db.Channel, evictVoice func(channelID int64)) (archivedRow *db.Channel, err error) {
	if !existing.Archived {
		if err := s.st.AdminUpdateChannel(ctx, existing.ID, db.ChannelUpdate{
			Name:                     existing.Name,
			Topic:                    existing.Topic,
			CategoryID:               existing.CategoryID,
			CategoryIfExists:         true,
			SlowMode:                 existing.SlowMode,
			Position:                 existing.Position,
			Archived:                 true,
			NSFW:                     existing.NSFW,
			VoiceMaxUsers:            existing.VoiceMaxUsers,
			VoiceMaxVideo:            existing.VoiceMaxVideo,
			DefaultNotificationLevel: existing.DefaultNotificationLevel,
			TextChat:                 existing.TextChat,
		}); err != nil {
			return nil, fmt.Errorf("%w: failed to delete channel: %w", ErrInternal, err)
		}
	}

	if evictVoice != nil {
		evictVoice(existing.ID)
	}

	delCtx := context.WithoutCancel(ctx)
	if err := s.st.AdminDeleteChannel(delCtx, existing.ID); err != nil {
		if !existing.Archived {
			if archived, gErr := s.st.GetChannel(delCtx, existing.ID); gErr == nil && archived != nil {
				return archived, fmt.Errorf("%w: failed to delete channel: %w", ErrInternal, err)
			}
		}
		return nil, fmt.Errorf("%w: failed to delete channel: %w", ErrInternal, err)
	}
	return nil, nil
}

// writtenNameAndNSFW returns the name and label of the row an update wrote, or
// the requested ones when that row could not be read back.
func writtenNameAndNSFW(written *db.Channel, requestedName string, requestedNSFW bool) (string, bool) {
	if written == nil {
		return requestedName, requestedNSFW
	}
	return written.Name, written.NSFW
}
