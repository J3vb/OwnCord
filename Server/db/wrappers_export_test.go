package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"time"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// The wrappers below are conveniences for db_test: each forwards to the
// production entry point with the defaults the tests want. Production code
// calls the entry points directly.

// SearchMessages runs a full-text search scoped to channelID when non-nil,
// else across every channel not pending import, via SearchMessagesFiltered.
func (d *DB) SearchMessages(ctx context.Context, query string, channelID *int64, page SearchPage) ([]MessageSearchResult, error) {
	if !HasSearchTerms(query) {
		return []MessageSearchResult{}, nil
	}
	var channelIDs []int64
	if channelID != nil {
		channelIDs = []int64{*channelID}
	} else {
		all, err := d.allChannelIDs(ctx)
		if err != nil {
			return nil, fmt.Errorf("SearchMessages: %w", err)
		}
		channelIDs = all
	}
	if len(channelIDs) == 0 {
		return []MessageSearchResult{}, nil
	}
	return d.SearchMessagesFiltered(ctx, SearchQuery{Text: query, ChannelIDs: channelIDs}, page)
}

// SearchMessagesInChannels searches only channelIDs.
func (d *DB) SearchMessagesInChannels(ctx context.Context, query string, channelIDs []int64, page SearchPage) ([]MessageSearchResult, error) {
	if len(channelIDs) == 0 || !HasSearchTerms(query) {
		return []MessageSearchResult{}, nil
	}
	return d.SearchMessagesFiltered(ctx, SearchQuery{Text: query, ChannelIDs: channelIDs}, page)
}

func (d *DB) allChannelIDs(ctx context.Context) ([]int64, error) {
	rows, err := d.reader.QueryContext(ctx, `SELECT id FROM channels WHERE import_pending = 0`)
	if err != nil {
		return nil, fmt.Errorf("allChannelIDs: %w", err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("allChannelIDs scan: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("allChannelIDs rows: %w", err)
	}
	return ids, nil
}

// PurgeChannelMessages is the purge without a removal ledger row: the same
// selection and soft delete as PurgeChannelMessagesWithAction in one writer
// transaction.
func (d *DB) PurgeChannelMessages(ctx context.Context, channelID, before int64, limit int) ([]int64, error) {
	if limit < 1 {
		return []int64{}, nil
	}
	tx, err := d.writer.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("PurgeChannelMessages begin tx: %w", err)
	}
	defer tx.Rollback()
	ids, err := purgeChannelMessagesTx(ctx, tx, channelID, before, limit)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("PurgeChannelMessages commit: %w", err)
	}
	return ids, nil
}

// IncrementMentionCounts is IncrementMentionCountsBatch for one message.
func (d *DB) IncrementMentionCounts(ctx context.Context, channelID, msgID int64, userIDs []int64) error {
	_, err := d.IncrementMentionCountsBatch(ctx, channelID, []MentionBatchEntry{{MsgID: msgID, UserIDs: userIDs}})
	return err
}

// ListThreads is ListThreadsBy with the default sort and no tag filter.
func (d *DB) ListThreads(ctx context.Context, parentID int64, archived bool, after ThreadCursor, limit int) ([]ThreadListRow, error) {
	return d.ListThreadsBy(ctx, parentID, archived, ThreadListOptions{}, after, limit)
}

// EraseAccount runs the three erasure stages (EraseAccountLock with the
// last-admin guard, EraseAccountDrain, EraseAccountFinish) back to back, as
// the service's Erase does without a deadline.
func (d *DB) EraseAccount(ctx context.Context, userID int64, subjectToken string) (*ErasureJob, error) {
	return d.eraseAccount(ctx, userID, subjectToken, true)
}

// DeleteOrphanedAttachments is DeleteOrphanedAttachmentsBefore with one cutoff
// for both halves.
func (d *DB) DeleteOrphanedAttachments(ctx context.Context, cutoff time.Time) ([]string, error) {
	return d.DeleteOrphanedAttachmentsBefore(ctx, cutoff, cutoff)
}

// BackupTo is BackupToSafe under the default data/backups root.
func (d *DB) BackupTo(ctx context.Context, path string) error {
	return d.BackupToSafe(ctx, path, filepath.Join("data", "backups"))
}

// CountEligibleModerators counts other users (not the actor, appellant, id 0 or
// the effectively banned) whose role holds permBit or adminBit: the count form of
// the EligibleModeratorExists clause the appeal paths ask, kept so the tests can
// assert exact counts.
func (d *DB) CountEligibleModerators(ctx context.Context, excludeActorID, excludeAppellantID, permBit, adminBit int64) (int64, error) {
	n, err := d.q.CountUsersWithPermission(ctx, dbgen.CountUsersWithPermissionParams{
		ExcludeActorID: excludeActorID, ExcludeAppellantID: excludeAppellantID, PermBit: permBit, AdminBit: adminBit,
	})
	if err != nil {
		return 0, fmt.Errorf("CountEligibleModerators: %w", err)
	}
	return n, nil
}

// StartRetentionRun opens an empty run row and returns its id, for tests that
// build a journal state by hand; production opens runs lazily inside
// SweepRetentionJournaled.
func (d *DB) StartRetentionRun(ctx context.Context) (int64, error) {
	res, err := d.writer.ExecContext(ctx, `INSERT INTO retention_runs DEFAULT VALUES`)
	if err != nil {
		return 0, fmt.Errorf("StartRetentionRun: %w", err)
	}
	return res.LastInsertId()
}

// RecordRetentionRunFiles replaces a run's file list and counts.
func (d *DB) RecordRetentionRunFiles(ctx context.Context, runID int64, channels, deleted int, files []string) error {
	if files == nil {
		files = []string{}
	}
	encoded, err := json.Marshal(files)
	if err != nil {
		return fmt.Errorf("RecordRetentionRunFiles encode: %w", err)
	}
	if _, err := d.writer.ExecContext(ctx,
		`UPDATE retention_runs SET channels = ?, messages_deleted = ?, files = ? WHERE id = ?`,
		channels, deleted, string(encoded), runID); err != nil {
		return fmt.Errorf("RecordRetentionRunFiles: %w", err)
	}
	return nil
}

// GetRetentionRun returns one run, or ErrNotFound.
func (d *DB) GetRetentionRun(ctx context.Context, id int64) (*RetentionRun, error) {
	var r RetentionRun
	var files, purge string
	err := d.reader.QueryRowContext(ctx,
		`SELECT id, started_at, finished_at, channels, messages_deleted, files, files_removed, purge_pending, COALESCE(last_error, '') FROM retention_runs WHERE id = ?`, id).
		Scan(&r.ID, &r.StartedAt, &r.FinishedAt, &r.Channels, &r.MessagesDeleted, &files, &r.FilesRemoved, &purge, &r.LastError)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("GetRetentionRun: %w", err)
	}
	if err := decodeRetentionRunLists(&r, files, purge); err != nil {
		return nil, err
	}
	return &r, nil
}
