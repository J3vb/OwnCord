package db

import (
	"context"
	"errors"
	"fmt"

	"database/sql"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// BlockUser adds a block from blocker to blocked and, in the same
// transaction, drops the blocker's standing trust in the blocked user — so an
// unblock later does not silently reinstate it and the blocked user's next
// message lands in Message Requests. A request from the blocked user still
// waiting in the blocker's inbox is decided as blocked in the same
// transaction, so it cannot be accepted afterwards. Only the blocker→blocked
// direction is revoked. Idempotent — re-blocking a user that is already blocked changes
// nothing (INSERT OR IGNORE).
func (d *DB) BlockUser(ctx context.Context, blockerID, blockedID int64) error {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("BlockUser begin: %w", err)
	}
	defer tx.Rollback()
	q := d.q.WithTx(tx)

	if err := q.BlockUser(ctx, dbgen.BlockUserParams{
		BlockerID: blockerID,
		BlockedID: blockedID,
	}); err != nil {
		return fmt.Errorf("BlockUser: %w", err)
	}
	if err := q.UntrustSender(ctx, dbgen.UntrustSenderParams{
		RecipientID: blockerID,
		SenderID:    blockedID,
	}); err != nil {
		return fmt.Errorf("BlockUser untrust: %w", err)
	}
	if _, err := q.BlockPendingMessageRequestFromSender(ctx, dbgen.BlockPendingMessageRequestFromSenderParams{
		RecipientID: blockerID,
		SenderID:    blockedID,
	}); err != nil {
		return fmt.Errorf("BlockUser decide pending request: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("BlockUser commit: %w", err)
	}
	return nil
}

// UnblockUser removes a block and, in the same transaction, clears any
// already-decided message request from the unblocked user: message_requests
// keeps one row per pair forever, so a decided row would swallow their next
// first message instead of letting a fresh request form. A still-pending
// request is kept. Idempotent — unblocking a non-blocked user is a no-op and
// leaves any decided request (e.g. ignored) in place.
func (d *DB) UnblockUser(ctx context.Context, blockerID, blockedID int64) error {
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("UnblockUser begin: %w", err)
	}
	defer tx.Rollback()
	q := d.q.WithTx(tx)

	removed, err := q.UnblockUser(ctx, dbgen.UnblockUserParams{
		BlockerID: blockerID,
		BlockedID: blockedID,
	})
	if err != nil {
		return fmt.Errorf("UnblockUser: %w", err)
	}
	if removed == 0 {
		return nil
	}
	if err := q.DeleteDecidedMessageRequestByPair(ctx, dbgen.DeleteDecidedMessageRequestByPairParams{
		SenderID:    blockedID,
		RecipientID: blockerID,
	}); err != nil {
		return fmt.Errorf("UnblockUser reset request: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("UnblockUser commit: %w", err)
	}
	return nil
}

// IsBlocked returns true if blockerID has blocked blockedID.
func (d *DB) IsBlocked(ctx context.Context, blockerID, blockedID int64) (bool, error) {
	_, err := d.q.IsBlocked(ctx, dbgen.IsBlockedParams{
		BlockerID: blockerID,
		BlockedID: blockedID,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("IsBlocked: %w", err)
	}
	return true, nil
}

// IsEitherBlocked reports whether either user has blocked the other; DM authorization
// denies messaging then.
func (d *DB) IsEitherBlocked(ctx context.Context, userA, userB int64) (bool, error) {
	_, err := d.q.IsEitherBlocked(ctx, dbgen.IsEitherBlockedParams{
		BlockerID:   userA,
		BlockedID:   userB,
		BlockerID_2: userB,
		BlockedID_2: userA,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("IsEitherBlocked: %w", err)
	}
	return true, nil
}

// ListBlockedUsers returns the IDs of all users blocked by the given user.
func (d *DB) ListBlockedUsers(ctx context.Context, blockerID int64) ([]int64, error) {
	ids, err := d.q.ListBlockedUsers(ctx, blockerID)
	if err != nil {
		return nil, fmt.Errorf("ListBlockedUsers: %w", err)
	}
	return ids, nil
}
