package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// Sidebar pins (migration 098). A pin is a private preference, never permission: nothing here decides who may
// read a channel, and a caller filters the list to what the user can still read before it reaches a client.

// MaxSidebarPins is the per-user cap on pinned channels and DMs.
const MaxSidebarPins = 50

var (
	// ErrSidebarPinsFull is returned when pinning one more channel would exceed MaxSidebarPins.
	ErrSidebarPinsFull = errors.New("sidebar pins full")
	// ErrSidebarPinChannelGone is returned when the channel to pin no longer exists.
	ErrSidebarPinChannelGone = errors.New("sidebar pin channel gone")
)

// SidebarPins is a user's pinned channel ids, oldest pin first, with the change counter they were read at.
type SidebarPins struct {
	ChannelIDs []int64
	Rev        int64
}

func sidebarPinRev(v any) (int64, error) {
	switch n := v.(type) {
	case int64:
		return n, nil
	case nil:
		return 0, nil
	default:
		return 0, fmt.Errorf("unexpected rev type %T", v)
	}
}

func readSidebarPins(ctx context.Context, q *dbgen.Queries, userID int64) (SidebarPins, error) {
	ids, err := q.ListSidebarPinChannelIDs(ctx, userID)
	if err != nil {
		return SidebarPins{}, fmt.Errorf("list pins: %w", err)
	}
	raw, err := q.GetSidebarPinRev(ctx, userID)
	if err != nil {
		return SidebarPins{}, fmt.Errorf("get rev: %w", err)
	}
	rev, err := sidebarPinRev(raw)
	if err != nil {
		return SidebarPins{}, fmt.Errorf("get rev: %w", err)
	}
	if ids == nil {
		ids = []int64{}
	}
	return SidebarPins{ChannelIDs: ids, Rev: rev}, nil
}

// SetSidebarPin pins or unpins channelID for userID and returns the list after the change. Both directions are
// idempotent: a repeat changes nothing and leaves the rev alone. A real change bumps the rev in the same writer
// transaction as the write, and the list is read back inside it, so two racing changes each return a
// consistent list and rev. Pinning a new channel at the cap is ErrSidebarPinsFull, and a channel deleted
// meanwhile is ErrSidebarPinChannelGone.
func (d *DB) SetSidebarPin(ctx context.Context, userID, channelID int64, pinned bool) (SidebarPins, bool, error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return SidebarPins{}, false, fmt.Errorf("SetSidebarPin begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	q := d.q.WithTx(tx)

	var changed bool
	if pinned {
		n, err := q.CountSidebarPins(ctx, userID)
		if err != nil {
			return SidebarPins{}, false, fmt.Errorf("SetSidebarPin count: %w", err)
		}
		rows, err := q.InsertSidebarPin(ctx, dbgen.InsertSidebarPinParams{UserID: userID, ChannelID: channelID})
		switch {
		case err != nil && strings.Contains(err.Error(), "FOREIGN KEY"):
			return SidebarPins{}, false, ErrSidebarPinChannelGone
		case err != nil:
			return SidebarPins{}, false, fmt.Errorf("SetSidebarPin insert: %w", err)
		}
		if rows > 0 && n >= MaxSidebarPins {
			// Rolled back with the transaction: the insert never lands.
			return SidebarPins{}, false, ErrSidebarPinsFull
		}
		changed = rows > 0
	} else {
		rows, err := q.DeleteSidebarPin(ctx, dbgen.DeleteSidebarPinParams{UserID: userID, ChannelID: channelID})
		if err != nil {
			return SidebarPins{}, false, fmt.Errorf("SetSidebarPin delete: %w", err)
		}
		changed = rows > 0
	}
	if changed {
		if _, err := q.BumpSidebarPinRev(ctx, userID); err != nil {
			return SidebarPins{}, false, fmt.Errorf("SetSidebarPin bump rev: %w", err)
		}
	}
	out, err := readSidebarPins(ctx, q, userID)
	if err != nil {
		return SidebarPins{}, false, fmt.Errorf("SetSidebarPin: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return SidebarPins{}, false, fmt.Errorf("SetSidebarPin commit: %w", err)
	}
	return out, changed, nil
}

// ListSidebarPins returns userID's pinned channel ids, oldest first, and the rev, from one read transaction.
func (d *DB) ListSidebarPins(ctx context.Context, userID int64) (SidebarPins, error) {
	tx, err := d.reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return SidebarPins{}, fmt.Errorf("ListSidebarPins begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	out, err := readSidebarPins(ctx, d.q.WithTx(tx), userID)
	if err != nil {
		return SidebarPins{}, fmt.Errorf("ListSidebarPins: %w", err)
	}
	return out, nil
}

// BumpSidebarPins raises userID's rev without changing a pin and returns the list at the new rev, both in one
// writer transaction. A caller that resends the list because what the user can read changed bumps first, so
// each resend carries its own rev and a client keeps the newest one whatever order the frames arrive in.
func (d *DB) BumpSidebarPins(ctx context.Context, userID int64) (SidebarPins, error) {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return SidebarPins{}, fmt.Errorf("BumpSidebarPins begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	q := d.q.WithTx(tx)
	if _, err := q.BumpSidebarPinRev(ctx, userID); err != nil {
		return SidebarPins{}, fmt.Errorf("BumpSidebarPins bump rev: %w", err)
	}
	out, err := readSidebarPins(ctx, q, userID)
	if err != nil {
		return SidebarPins{}, fmt.Errorf("BumpSidebarPins: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return SidebarPins{}, fmt.Errorf("BumpSidebarPins commit: %w", err)
	}
	return out, nil
}

// SidebarPinUsers returns the users who pinned channelID, whether or not they can still read it.
func (d *DB) SidebarPinUsers(ctx context.Context, channelID int64) ([]int64, error) {
	ids, err := d.q.ListSidebarPinUsers(ctx, channelID)
	if err != nil {
		return nil, fmt.Errorf("SidebarPinUsers: %w", err)
	}
	return ids, nil
}

// DeleteSidebarPins removes userID's pins on channelIDs in one transaction, without a rev bump: the caller
// only drops pins the user cannot see, so the list a client holds does not change.
func (d *DB) DeleteSidebarPins(ctx context.Context, userID int64, channelIDs []int64) error {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("DeleteSidebarPins begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	q := d.q.WithTx(tx)
	for _, id := range channelIDs {
		if _, err := q.DeleteSidebarPin(ctx, dbgen.DeleteSidebarPinParams{UserID: userID, ChannelID: id}); err != nil {
			return fmt.Errorf("DeleteSidebarPins delete: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("DeleteSidebarPins commit: %w", err)
	}
	return nil
}
