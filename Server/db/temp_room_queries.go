package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// TempVoice holds a voice channel's join-to-create state (migration 102). A hub
// (JoinToCreate) is never joined: joining it makes the member a TempRoom of their
// own, which the server deletes once it stays empty. TempOwnerID is 0 when the
// owner's account is gone.
type TempVoice struct {
	JoinToCreate bool  `json:"join_to_create"`
	TempRoom     bool  `json:"temp_room"`
	TempOwnerID  int64 `json:"temp_owner_id"`
}

// ErrTempRoomLimit means the server already holds the most temporary voice rooms it allows.
var ErrTempRoomLimit = errors.New("temporary voice room limit reached")

// ErrTempRoomClosing means the owner's room is being deleted: archived, its row not yet
// gone. A new room can be opened once it is.
var ErrTempRoomClosing = errors.New("temporary voice room is closing")

// TempRoomRef is one temporary voice room, its owner (0 when the account is gone) and
// whether it is archived, so on its way out.
type TempRoomRef struct {
	ID       int64
	OwnerID  int64
	Archived bool
}

// NewTempRoom is a temporary voice room to make for OwnerID next to the join-to-create
// channel HubID. Max is the most temporary rooms the server may hold.
type NewTempRoom struct {
	OwnerID int64
	HubID   int64
	Name    string
	Max     int
}

// OpenTempRoom returns the owner's temporary room, making it when they have none. The
// owner lookup, the hub check, the limit and the insert share one writer transaction, so
// two joins racing for the same owner end in one room (idx_channels_temp_owner backs it
// up). A new room sits in the hub's category at the hub's position, with a copy of the
// hub's role and member overrides and its sync flag. existing is true when the owner
// already had a room: then nothing is written. An owner's room that is archived, so on its
// way out, is ErrTempRoomClosing. A hub that is gone, archived or no longer
// join-to-create is ErrNotFound. A full server is ErrTempRoomLimit.
func (d *DB) OpenTempRoom(ctx context.Context, r NewTempRoom) (id int64, existing bool, err error) {
	err = d.inWriteTx(ctx, "OpenTempRoom", func(q *dbgen.Queries) error {
		owner := r.OwnerID
		got, gErr := q.GetTempRoomByOwner(ctx, &owner)
		switch {
		case gErr == nil && got.Archived != 0:
			return ErrTempRoomClosing
		case gErr == nil:
			id, existing = got.ID, true
			return nil
		case !errors.Is(gErr, sql.ErrNoRows):
			return gErr
		}
		hubRow, hErr := q.GetChannel(ctx, r.HubID)
		if errors.Is(hErr, sql.ErrNoRows) {
			return ErrNotFound
		}
		if hErr != nil {
			return hErr
		}
		hub := channelFromFields(channelFields(hubRow))
		if hub.Archived || !hub.JoinToCreate || hub.Type != "voice" {
			return ErrNotFound
		}
		n, cErr := q.CountTempRooms(ctx)
		if cErr != nil {
			return cErr
		}
		if r.Max > 0 && n >= int64(r.Max) {
			return ErrTempRoomLimit
		}
		synced, sErr := q.GetChannelPermissionsSynced(ctx, hub.ID)
		if sErr != nil {
			return sErr
		}
		var category *int64
		if hub.CategoryID != 0 {
			cat := hub.CategoryID
			category = &cat
		}
		res, iErr := q.CreateTempRoom(ctx, dbgen.CreateTempRoomParams{
			Name:              r.Name,
			CategoryID:        category,
			Position:          int64(hub.Position),
			OwnerID:           &owner,
			VoiceMaxVideo:     int64(hub.VoiceMaxVideo),
			PermissionsSynced: synced,
		})
		if iErr != nil {
			return iErr
		}
		id, iErr = res.LastInsertId()
		if iErr != nil {
			return iErr
		}
		copyArgs := dbgen.CopyChannelRoleOverridesParams{ToChannelID: id, FromChannelID: hub.ID}
		if err := q.CopyChannelRoleOverrides(ctx, copyArgs); err != nil {
			return err
		}
		return q.CopyChannelUserOverrides(ctx, dbgen.CopyChannelUserOverridesParams(copyArgs))
	})
	if err != nil {
		return 0, false, fmt.Errorf("OpenTempRoom: %w", err)
	}
	return id, existing, nil
}

// SetChannelJoinToCreate turns a voice channel's join-to-create flag on or off. Only a
// voice channel that is neither a temporary room nor the AFK channel matches, else
// ErrNotFound.
func (d *DB) SetChannelJoinToCreate(ctx context.Context, channelID int64, on bool) error {
	var flag int64
	if on {
		flag = 1
	}
	n, err := d.q.SetChannelJoinToCreate(ctx, dbgen.SetChannelJoinToCreateParams{JoinToCreate: flag, ID: channelID})
	if err != nil {
		return fmt.Errorf("SetChannelJoinToCreate: %w", err)
	}
	if n == 0 {
		return fmt.Errorf("SetChannelJoinToCreate: channel %d: %w", channelID, ErrNotFound)
	}
	return nil
}

// UpdateTempRoom writes the settings a room's owner changed; a nil one keeps the row's
// value, so two edits of different settings never undo each other. A channel that is not
// a live temporary room is ErrNotFound.
func (d *DB) UpdateTempRoom(ctx context.Context, channelID int64, name *string, maxUsers *int) error {
	var limit *int64
	if maxUsers != nil {
		v := int64(*maxUsers)
		limit = &v
	}
	n, err := d.q.UpdateTempRoom(ctx, dbgen.UpdateTempRoomParams{Name: name, VoiceMaxUsers: limit, ID: channelID})
	if err != nil {
		return fmt.Errorf("UpdateTempRoom: %w", err)
	}
	if n == 0 {
		return fmt.Errorf("UpdateTempRoom: channel %d: %w", channelID, ErrNotFound)
	}
	return nil
}

// ListTempRooms returns every temporary voice room with its owner, archived ones included.
func (d *DB) ListTempRooms(ctx context.Context) ([]TempRoomRef, error) {
	rows, err := d.q.ListTempRooms(ctx)
	if err != nil {
		return nil, fmt.Errorf("ListTempRooms: %w", err)
	}
	out := make([]TempRoomRef, 0, len(rows))
	for _, r := range rows {
		out = append(out, TempRoomRef{ID: r.ID, OwnerID: r.OwnerID, Archived: r.Archived != 0})
	}
	return out, nil
}
