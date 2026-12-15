package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/J3vb/OwnCord/Server/dbtime"
)

// GetAccountCreatedAt returns when the account was created; ErrNotFound when there is no such user.
func (d *DB) GetAccountCreatedAt(ctx context.Context, userID int64) (time.Time, error) {
	var raw string
	err := d.reader.QueryRowContext(ctx, `SELECT created_at FROM users WHERE id = ?`, userID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, fmt.Errorf("GetAccountCreatedAt: %w", ErrNotFound)
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("GetAccountCreatedAt: %w", err)
	}
	t, ok := dbtime.Parse(raw)
	if !ok {
		return time.Time{}, fmt.Errorf("GetAccountCreatedAt: unreadable created_at %q", raw)
	}
	return t, nil
}
