package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
	"github.com/J3vb/OwnCord/Server/permissions"
)

var _ SidebarPinStore = (*db.DB)(nil)

// Sidebar pins (migration 098): the channels and DMs a user keeps at the top of their own sidebar. A pin is a
// private preference, never permission; every list handed to a client is filtered to what the user can still
// read.

// MaxSidebarPins is the per-user cap on pins.
const MaxSidebarPins = db.MaxSidebarPins

// sidebarPinWriteTimeout bounds a pin write, which runs detached from the frame's context once the gate has
// passed.
const sidebarPinWriteTimeout = 5 * time.Second

// SidebarPinStore is the data access the pin service needs; deliberately not part of Store.
type SidebarPinStore interface {
	subjectStore
	GetChannel(ctx context.Context, id int64) (*db.Channel, error)
	SetSidebarPin(ctx context.Context, userID, channelID int64, pinned bool) (db.SidebarPins, bool, error)
	ListSidebarPins(ctx context.Context, userID int64) (db.SidebarPins, error)
}

// SidebarPinService keeps each user's pinned channels. Every call is keyed by the owner; nothing here reads
// another user's pins.
type SidebarPinService struct {
	st    SidebarPinStore
	perms *PermissionService
}

// NewSidebarPinService creates a SidebarPinService.
func NewSidebarPinService(st SidebarPinStore, perms *PermissionService) *SidebarPinService {
	return &SidebarPinService{st: st, perms: perms}
}

// canRead reports whether userID may view channel id: a server channel they may VIEW or a DM they are in.
// A missing channel is not readable.
func (s *SidebarPinService) canRead(ctx context.Context, userID, channelID int64) (bool, error) {
	ch, err := s.st.GetChannel(ctx, channelID)
	if err != nil {
		return false, fmt.Errorf("%w: load channel: %w", ErrInternal, err)
	}
	if ch == nil {
		return false, nil
	}
	sub, err := channelSubject(ctx, s.st, s.perms, userID, ch, false)
	if err != nil {
		return false, err
	}
	return permissions.CanViewChannel(sub) == nil, nil
}

// readable keeps the ids userID may read, in order. A non-nil among is the set the caller already resolved
// and replaces the per-channel check.
func (s *SidebarPinService) readable(ctx context.Context, userID int64, ids []int64, among map[int64]struct{}) ([]int64, error) {
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if among != nil {
			if _, ok := among[id]; ok {
				out = append(out, id)
			}
			continue
		}
		ok, err := s.canRead(ctx, userID, id)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, id)
		}
	}
	return out, nil
}

// SetPin pins or unpins channelID for userID and returns the readable pin list, oldest first, with the rev.
// Pinning needs read access (an unreadable or unknown channel is ErrNotFound) and the 50 pin cap (ErrBadRequest);
// unpinning never needs access. A repeat is a no-op that returns the current list without bumping the rev.
func (s *SidebarPinService) SetPin(ctx context.Context, userID, channelID int64, pinned bool) ([]int64, int64, error) {
	if channelID <= 0 {
		return nil, 0, fmt.Errorf("%w: channel_id must be positive", ErrBadRequest)
	}
	if pinned {
		ok, err := s.canRead(ctx, userID, channelID)
		if err != nil {
			return nil, 0, err
		}
		if !ok {
			return nil, 0, fmt.Errorf("%w: channel not found", ErrNotFound)
		}
	}
	// Past the gate the write is committed work: a hang-up must not leave it half applied.
	tail, cancel := context.WithTimeout(context.WithoutCancel(ctx), sidebarPinWriteTimeout)
	defer cancel()
	res, _, err := s.st.SetSidebarPin(tail, userID, channelID, pinned)
	switch {
	case errors.Is(err, db.ErrSidebarPinsFull):
		return nil, 0, fmt.Errorf("%w: at most %d pinned channels", ErrBadRequest, MaxSidebarPins)
	case errors.Is(err, db.ErrSidebarPinChannelGone):
		return nil, 0, fmt.Errorf("%w: channel not found", ErrNotFound)
	case err != nil:
		return nil, 0, fmt.Errorf("%w: set sidebar pin: %w", ErrInternal, err)
	}
	ids, err := s.readable(tail, userID, res.ChannelIDs, nil)
	if err != nil {
		return nil, 0, err
	}
	return ids, res.Rev, nil
}

// ListPins returns userID's pins they can still read, oldest first, with the rev. A non-nil readable is the
// set of channel ids the caller already resolved as readable (ready has them) and replaces the permission walk
// per pin; nil walks each pin.
func (s *SidebarPinService) ListPins(ctx context.Context, userID int64, readable map[int64]struct{}) ([]int64, int64, error) {
	return s.listPins(ctx, userID, readable)
}

func (s *SidebarPinService) listPins(ctx context.Context, userID int64, among map[int64]struct{}) ([]int64, int64, error) {
	res, err := s.st.ListSidebarPins(ctx, userID)
	if err != nil {
		return nil, 0, fmt.Errorf("%w: list sidebar pins: %w", ErrInternal, err)
	}
	ids, err := s.readable(ctx, userID, res.ChannelIDs, among)
	if err != nil {
		return nil, 0, err
	}
	return ids, res.Rev, nil
}
