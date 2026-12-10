package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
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
	BumpSidebarPins(ctx context.Context, userID int64) (db.SidebarPins, error)
	SidebarPinUsers(ctx context.Context, channelID int64) ([]int64, error)
	DeleteSidebarPins(ctx context.Context, userID int64, channelIDs []int64) error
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
// as readable: a pin inside it is kept without a lookup, and a pin outside it still gets the full check, since
// the caller's set may be narrower than what the user can read (a DM they closed is still theirs).
func (s *SidebarPinService) readable(ctx context.Context, userID int64, ids []int64, among map[int64]struct{}) ([]int64, error) {
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if _, ok := among[id]; ok {
			out = append(out, id)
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

// pruneUnreadable deletes userID's pins they can no longer read and reports how many went. A pin at the cap
// that nobody can see would otherwise block new pins with no way to drop it from the UI. The visible list does
// not change, so the rev stays.
func (s *SidebarPinService) pruneUnreadable(ctx context.Context, userID int64) (int, error) {
	res, err := s.st.ListSidebarPins(ctx, userID)
	if err != nil {
		return 0, fmt.Errorf("%w: list sidebar pins: %w", ErrInternal, err)
	}
	var gone []int64
	for _, id := range res.ChannelIDs {
		ok, err := s.canRead(ctx, userID, id)
		if err != nil {
			return 0, err
		}
		if !ok {
			gone = append(gone, id)
		}
	}
	if len(gone) == 0 {
		return 0, nil
	}
	if err := s.st.DeleteSidebarPins(ctx, userID, gone); err != nil {
		return 0, fmt.Errorf("%w: prune sidebar pins: %w", ErrInternal, err)
	}
	return len(gone), nil
}

// SetPin pins or unpins channelID for userID and returns the readable pin list, oldest first, with the rev.
// Pinning needs read access (an unreadable or unknown channel is ErrNotFound) and the 50 pin cap (ErrBadRequest);
// unpinning never needs access. A repeat is a no-op that returns the current list without bumping the rev.
// Only readable pins count toward the cap: at the cap the pins the user can no longer read are deleted and the
// pin is tried once more.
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
	if errors.Is(err, db.ErrSidebarPinsFull) {
		n, perr := s.pruneUnreadable(tail, userID)
		if perr != nil {
			return nil, 0, perr
		}
		if n > 0 {
			res, _, err = s.st.SetSidebarPin(tail, userID, channelID, pinned)
		}
	}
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
		// The write landed: answer with the stored list rather than report a failure for a change that
		// took effect. A later ready or update filters it again.
		slog.Warn("service: sidebar pins readable filter failed, returning the unfiltered list", "user_id", userID, "err", err)
		return slices.Clone(res.ChannelIDs), res.Rev, nil
	}
	return ids, res.Rev, nil
}

// PinsAny reports whether any of channelIDs is among userID's stored pins, readable or not: a channel
// that comes back into view may be one the user pinned before losing it.
func (s *SidebarPinService) PinsAny(ctx context.Context, userID int64, channelIDs []int64) (bool, error) {
	res, err := s.st.ListSidebarPins(ctx, userID)
	if err != nil {
		return false, fmt.Errorf("%w: list sidebar pins: %w", ErrInternal, err)
	}
	for _, id := range channelIDs {
		if slices.Contains(res.ChannelIDs, id) {
			return true, nil
		}
	}
	return false, nil
}

// RefreshPins raises userID's rev and returns their readable pins at the new rev. It is for a resend after a
// change in what the user can read: two such resends close together may filter the list differently, and the
// bump gives the later one the higher rev, so a client keeps it even when the earlier frame arrives last. The
// access check runs after the bump, and every access change triggers its own resend, so the list at the
// highest rev was filtered after the last change that triggered one.
func (s *SidebarPinService) RefreshPins(ctx context.Context, userID int64) ([]int64, int64, error) {
	tail, cancel := context.WithTimeout(context.WithoutCancel(ctx), sidebarPinWriteTimeout)
	defer cancel()
	res, err := s.st.BumpSidebarPins(tail, userID)
	if err != nil {
		return nil, 0, fmt.Errorf("%w: bump sidebar pins: %w", ErrInternal, err)
	}
	ids, err := s.readable(tail, userID, res.ChannelIDs, nil)
	if err != nil {
		return nil, 0, err
	}
	return ids, res.Rev, nil
}

// PinnedBy returns the users who pinned channelID, readable or not.
func (s *SidebarPinService) PinnedBy(ctx context.Context, channelID int64) ([]int64, error) {
	ids, err := s.st.SidebarPinUsers(ctx, channelID)
	if err != nil {
		return nil, fmt.Errorf("%w: sidebar pin users: %w", ErrInternal, err)
	}
	return ids, nil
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
