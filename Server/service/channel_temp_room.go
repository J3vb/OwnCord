package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

// MaxTempRooms is the most temporary voice rooms one server holds at a time.
const MaxTempRooms = 50

// tempRoomNameSuffix ends a new room's name: "<display name>'s room".
const tempRoomNameSuffix = "'s room"

// TempRoomStore is the persistence slice behind join-to-create voice channels (migration 102),
// asserted like AFKStore so the ratcheted Store does not grow.
type TempRoomStore interface {
	OpenTempRoom(ctx context.Context, r db.NewTempRoom) (int64, bool, error)
	SetChannelJoinToCreate(ctx context.Context, channelID int64, on bool) error
	UpdateTempRoom(ctx context.Context, channelID int64, name *string, maxUsers *int) error
	ListTempRooms(ctx context.Context) ([]db.TempRoomRef, error)
}

// ErrTempRoomLimit is the server's temporary room limit, reached.
var ErrTempRoomLimit = errors.New("too many voice rooms are open on this server")

// ErrTempRoomClosing is the member's previous room, still being deleted: worth a retry.
var ErrTempRoomClosing = errors.New("your previous voice room is closing, try again in a moment")

// OpenTempRoom returns the member's temporary voice room for the join-to-create channel
// hub, making it when they have none; created says which. The caller has already
// checked that the member may join hub. A new room copies the hub's overrides, so
// cached permissions of the members those rows name are dropped before it is returned.
func (s *ChannelService) OpenTempRoom(ctx context.Context, owner *db.User, hub *db.Channel) (room *db.Channel, created bool, err error) {
	if s.temp == nil {
		return nil, false, fmt.Errorf("%w: temporary room storage unavailable", ErrInternal)
	}
	if owner == nil || hub == nil || !hub.JoinToCreate {
		return nil, false, fmt.Errorf("not a join-to-create channel%.0w", ErrBadRequest)
	}
	name, err := s.freeTempRoomName(ctx, owner.EffectiveDisplayName(), hub.CategoryID)
	if err != nil {
		return nil, false, err
	}
	id, existing, err := s.temp.OpenTempRoom(ctx, db.NewTempRoom{OwnerID: owner.ID, HubID: hub.ID, Name: name, Max: MaxTempRooms})
	switch {
	case errors.Is(err, db.ErrTempRoomLimit):
		return nil, false, fmt.Errorf("%w%.0w", ErrTempRoomLimit, ErrConflict)
	case errors.Is(err, db.ErrTempRoomClosing):
		return nil, false, fmt.Errorf("%w%.0w", ErrTempRoomClosing, ErrConflict)
	case errors.Is(err, db.ErrNotFound):
		return nil, false, fmt.Errorf("%w: channel not found", ErrNotFound)
	case err != nil:
		return nil, false, fmt.Errorf("%w: failed to open voice room: %w", ErrInternal, err)
	}
	tail := context.WithoutCancel(ctx)
	room, err = s.st.GetChannel(tail, id)
	if err != nil {
		return nil, false, fmt.Errorf("%w: failed to fetch voice room: %w", ErrInternal, err)
	}
	if room == nil || room.Archived {
		// The sweep deleted the room between the transaction and this read.
		return nil, false, fmt.Errorf("%w%.0w", ErrTempRoomClosing, ErrConflict)
	}
	if existing {
		return room, false, nil
	}
	s.invalidatePermEffect(s.channelRowsEffect(tail, hub.ID))
	slog.Info("temporary voice room created", "owner_id", owner.ID, "hub_id", hub.ID, "channel_id", id)
	return room, true, nil
}

// channelRowsEffect is the members named by a channel's own override rows; a read failure
// affects everyone.
func (s *channelOverrides) channelRowsEffect(ctx context.Context, channelID int64) PermEffect {
	roles, err := s.st.ListChannelRoleOverrides(ctx, channelID)
	if err != nil {
		return PermEffect{Applied: true, AffectedAll: true}
	}
	users, err := s.st.ListChannelUserOverrides(ctx, channelID)
	if err != nil {
		return PermEffect{Applied: true, AffectedAll: true}
	}
	return s.overrideRowsEffect(ctx, roles, users)
}

// freeTempRoomName is "<display name>'s room", numbered from 2 when a voice channel of
// that name already sits in the category. The display name is cut so the whole fits
// MaxChannelNameLen.
func (s *ChannelService) freeTempRoomName(ctx context.Context, displayName string, categoryID int64) (string, error) {
	base := strings.TrimSpace(displayName)
	if base == "" {
		base = "Voice"
	}
	limit := MaxChannelNameLen - len([]rune(tempRoomNameSuffix)) - 3
	if r := []rune(base); len(r) > limit {
		base = strings.TrimSpace(string(r[:limit]))
	}
	base += tempRoomNameSuffix
	channels, err := s.st.ListChannels(ctx)
	if err != nil {
		return "", fmt.Errorf("%w: failed to list channels: %w", ErrInternal, err)
	}
	var taken []string
	for i := range channels {
		if channels[i].Type == "voice" && channels[i].CategoryID == categoryID {
			taken = append(taken, channels[i].Name)
		}
	}
	name := base
	for n := 2; n < 100; n++ {
		// The same comparison requireChannelNameFree makes, so a name picked here is one a rename could take.
		if !slices.ContainsFunc(taken, func(t string) bool { return sameChannelName(t, name) }) {
			return name, nil
		}
		name = fmt.Sprintf("%s %d", base, n)
	}
	return name, nil
}

// SetJoinToCreate turns a voice channel into a join-to-create channel or back
// (MANAGE_CHANNELS). Neither the AFK channel nor a temporary room qualifies. Audited
// as join_to_create_change; the row is re-read on an uncancellable tail.
func (s *ChannelService) SetJoinToCreate(ctx context.Context, actorID, channelID int64, on bool) (*db.Channel, error) {
	if s.temp == nil {
		return nil, fmt.Errorf("%w: temporary room storage unavailable", ErrInternal)
	}
	ch, err := s.ResolveGuildChannel(ctx, channelID)
	if err != nil {
		return nil, err
	}
	switch {
	case ch.Type != "voice":
		return nil, fmt.Errorf("only a voice channel can be join-to-create%.0w", ErrBadRequest)
	case ch.TempRoom:
		return nil, fmt.Errorf("a temporary voice room cannot be join-to-create%.0w", ErrBadRequest)
	case ch.AFK:
		return nil, fmt.Errorf("the AFK channel cannot be join-to-create%.0w", ErrBadRequest)
	case ch.JoinToCreate == on:
		return ch, nil
	}
	if err := s.temp.SetChannelJoinToCreate(ctx, channelID, on); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return nil, fmt.Errorf("%w: channel not found", ErrNotFound)
		}
		return nil, fmt.Errorf("%w: failed to update channel: %w", ErrInternal, err)
	}
	tail := context.WithoutCancel(ctx)
	updated, err := s.st.GetChannel(tail, channelID)
	if err != nil || updated == nil {
		return nil, fmt.Errorf("%w: failed to fetch channel: %w", ErrInternal, err)
	}
	detail := fmt.Sprintf("made #%s a join-to-create channel", ch.Name)
	if !on {
		detail = fmt.Sprintf("made #%s an ordinary voice channel", ch.Name)
	}
	db.WriteAudit(tail, s.st, actorID, "join_to_create_change", "channel", channelID, detail)
	return updated, nil
}

// TempRoomEdit is what a room's owner may change; a nil field is left as it is.
type TempRoomEdit struct {
	Name          *string
	VoiceMaxUsers *int
}

// EditTempRoom applies the owner's rename or user limit to their temporary room. Only
// the room's owner, while they can still see it, may: anyone else, and any id that is
// not a live temporary room, gets the same ErrNotFound. The name follows the channel name rules,
// the limit the admin bounds (0 = none).
func (s *ChannelService) EditTempRoom(ctx context.Context, actorID, channelID int64, edit TempRoomEdit) (*db.Channel, error) {
	if s.temp == nil {
		return nil, fmt.Errorf("%w: temporary room storage unavailable", ErrInternal)
	}
	ch, err := s.ResolveGuildChannel(ctx, channelID)
	if errors.Is(err, ErrInternal) {
		return nil, err
	}
	if err != nil {
		// A missing channel, a thread or a DM answers like any channel that is not a room.
		return nil, fmt.Errorf("%w: voice room not found", ErrNotFound)
	}
	// Everyone but the owner gets the same answer as for a channel that is not a room, so the
	// call says nothing about a room the caller may not see; an owner who has since lost sight
	// of their room is refused the same way.
	if !ch.TempRoom || ch.Archived || ch.TempOwnerID == 0 || ch.TempOwnerID != actorID {
		return nil, fmt.Errorf("%w: voice room not found", ErrNotFound)
	}
	if err := s.requireRoomView(ctx, actorID, channelID); err != nil {
		return nil, err
	}
	name, maxUsers, err := s.tempRoomEditValues(ctx, ch, edit)
	if err != nil {
		return nil, err
	}
	if name == nil && maxUsers == nil {
		return ch, nil
	}
	if err := s.temp.UpdateTempRoom(ctx, channelID, name, maxUsers); err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return nil, fmt.Errorf("%w: voice room not found", ErrNotFound)
		}
		return nil, fmt.Errorf("%w: failed to update voice room: %w", ErrInternal, err)
	}
	updated, err := s.st.GetChannel(context.WithoutCancel(ctx), channelID)
	if err != nil || updated == nil {
		return nil, fmt.Errorf("%w: failed to fetch voice room: %w", ErrInternal, err)
	}
	slog.Info("temporary voice room edited", "owner_id", actorID, "channel_id", channelID)
	return updated, nil
}

// ListTempRooms returns every temporary voice room and its owner.
func (s *ChannelService) ListTempRooms(ctx context.Context) ([]db.TempRoomRef, error) {
	if s.temp == nil {
		return nil, nil
	}
	rooms, err := s.temp.ListTempRooms(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to list voice rooms: %w", ErrInternal, err)
	}
	return rooms, nil
}

// DeleteTempRoom deletes an empty temporary voice room with the same archive, evict,
// delete order as AdminDeleteChannel, so a join racing it is refused or evicted rather
// than left in a deleted channel. Unaudited: the server, not a member, removes it.
// deleted is false when the channel is gone or not a temporary room. If the delete
// fails after the archive committed, the archived row is returned with the error.
func (s *ChannelService) DeleteTempRoom(ctx context.Context, channelID int64, evictVoice func(channelID int64)) (deleted bool, archivedRow *db.Channel, err error) {
	ch, err := s.st.GetChannel(ctx, channelID)
	if err != nil {
		return false, nil, fmt.Errorf("%w: failed to fetch voice room: %w", ErrInternal, err)
	}
	if ch == nil || !ch.TempRoom {
		return false, nil, nil
	}
	archivedRow, err = s.deleteChannelOrdered(ctx, ch, evictVoice)
	if err != nil {
		return false, archivedRow, err
	}
	slog.Info("temporary voice room deleted", "channel_id", channelID, "owner_id", ch.TempOwnerID)
	return true, nil, nil
}

// requireRoomView refuses, as not found, an owner who can no longer see their room.
func (s *ChannelService) requireRoomView(ctx context.Context, actorID, channelID int64) error {
	sub, err := s.accessSubject(ctx, actorID, channelID)
	if err != nil {
		return err
	}
	if permissions.CanViewChannel(sub) != nil {
		return fmt.Errorf("%w: voice room not found", ErrNotFound)
	}
	return nil
}

// tempRoomName is the cleaned new name for the room, or nil when it equals the current one.
// A member writes this name, so it follows the rules of the other text members show each other
// (display name, custom status, group DM name), not the admin channel-name cleaner.
func (s *ChannelService) tempRoomName(ctx context.Context, ch *db.Channel, raw string) (*string, error) {
	cleaned, err := cleanVisibleBounded(raw, MaxChannelNameLen, "name")
	if err != nil {
		// The reason alone, sentinel kept out of the text as the channel-name errors do.
		reason := strings.TrimPrefix(err.Error(), ErrBadRequest.Error()+": ")
		return nil, fmt.Errorf("%s%.0w", reason, ErrBadRequest)
	}
	if cleaned == "" {
		return nil, fmt.Errorf("name is required%.0w", ErrBadRequest)
	}
	if cleaned == ch.Name {
		return nil, nil
	}
	if !strings.EqualFold(cleaned, ch.Name) {
		if err := s.requireChannelNameFree(ctx, cleaned, ch.Type, ch.CategoryID, ch.ID); err != nil {
			return nil, err
		}
	}
	return &cleaned, nil
}

// tempRoomEditValues is the settings edit changes, checked: a cleaned name free in its
// category, and a limit within 0..maxVoiceLimit. A setting the edit leaves out, or sets to
// its current value, is nil, so the write leaves it as the row holds it.
func (s *ChannelService) tempRoomEditValues(ctx context.Context, ch *db.Channel, edit TempRoomEdit) (name *string, maxUsers *int, err error) {
	if edit.Name != nil {
		if name, err = s.tempRoomName(ctx, ch, *edit.Name); err != nil {
			return nil, nil, err
		}
	}
	if edit.VoiceMaxUsers != nil {
		v := *edit.VoiceMaxUsers
		if v < 0 || v > maxVoiceLimit {
			return nil, nil, fmt.Errorf("voice_max_users must be between 0 and %d%.0w", maxVoiceLimit, ErrBadRequest)
		}
		if v != ch.VoiceMaxUsers {
			maxUsers = &v
		}
	}
	return name, maxUsers, nil
}
