package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// EraseAccountFinish is the finish stage: one transaction over tables the drain left
// nearly empty. Every statement is idempotent, so it also sweeps whatever a send that
// passed auth before the lock wrote since. It turns the queued job into db_done with
// the union of the files every stage collected; after the commit it unlinks the audit
// history and truncates the WAL once. subjectToken is the deletion marker's token (see
// EraseAccount). A subject whose users row is already gone (a restore or operator can
// cause that) only has its job closed.
func (d *DB) EraseAccountFinish(ctx context.Context, userID int64, subjectToken string) (*ErasureJob, error) {
	var job *ErasureJob
	err := d.withErasureConn(ctx, userID, func(conn *sql.Conn) error {
		var err error
		job, err = eraseFinishTx(ctx, conn, userID, subjectToken)
		if err != nil {
			return err
		}
		if err := d.erasureHook("finish", 0); err != nil {
			return err
		}
		if d.testEraseCommitHook != nil {
			d.testEraseCommitHook()
		}
		// The audit writer's rule for the subject, installed after commit while this
		// connection is held: an entry a flush inserts after the transaction's UPDATE
		// is written unlinked (AuditWriter.Unlink); a refused transaction installs nothing.
		d.unlinkAuditsFor(userID, subjectToken)
		d.checkpointAfterErasure(ctx, conn, userID)
		return d.erasureHook("checkpoint", 0)
	})
	if err != nil {
		return nil, err
	}
	return job, nil
}

func eraseFinishTx(ctx context.Context, conn *sql.Conn, userID int64, subjectToken string) (*ErasureJob, error) {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("EraseAccount begin tx: %w", err)
	}
	defer tx.Rollback()

	q := dbgen.New(tx)
	queued, err := q.GetQueuedErasureJobForUser(ctx, userID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("EraseAccount queued job for user %d: %w", userID, ErrNotFound)
		}
		return nil, fmt.Errorf("EraseAccount queued job: %w", err)
	}
	var files []string
	if err := json.Unmarshal([]byte(queued.Files), &files); err != nil {
		return nil, fmt.Errorf("EraseAccount decode queued files: %w", err)
	}

	var erased erasedRows
	var username string
	err = tx.QueryRowContext(ctx, `SELECT username FROM users WHERE id = ?`, userID).Scan(&username)
	switch {
	case err == nil:
		erased, err = eraseSubjectRows(ctx, tx, userID, username, subjectToken, queued.ID)
		if err != nil {
			return nil, err
		}
		files = append(files, erased.files...)
	case errors.Is(err, sql.ErrNoRows):
	default:
		return nil, fmt.Errorf("EraseAccount fetch user: %w", err)
	}

	files = uniqueNames(files)
	encoded, err := json.Marshal(files)
	if err != nil {
		return nil, fmt.Errorf("EraseAccount encode files: %w", err)
	}
	n, err := q.MarkErasureJobDBDone(ctx, dbgen.MarkErasureJobDBDoneParams{Files: string(encoded), ID: queued.ID})
	if err != nil {
		return nil, fmt.Errorf("EraseAccount job: %w", err)
	}
	if n != 1 {
		return nil, fmt.Errorf("EraseAccount job %d: %w", queued.ID, ErrNotFound)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("EraseAccount commit: %w", err)
	}
	return &ErasureJob{
		ID: queued.ID, UserID: userID, State: ErasureStateDBDone, Files: files,
		ClosedDMs: erased.closedDMs, ClearedVoiceStatuses: erased.voiceStatuses, RenamedTempRooms: erased.tempRooms,
	}, nil
}

// erasedRows is what eraseSubjectRows hands back for after the commit: the files to remove
// and the live state connected clients are told about.
type erasedRows struct {
	files []string
	// closedDMs are the 1:1 DMs whose other side is left.
	closedDMs []ClosedDM
	// voiceStatuses are the voice channel sessions whose status line the subject had set, as
	// cleared.
	voiceStatuses []VoiceChannelSession
	// tempRooms are the join-to-create rooms the subject owned, renamed.
	tempRooms []int64
}

func eraseSubjectRows(ctx context.Context, tx *sql.Tx, userID int64, username, subjectToken string, jobID int64) (erasedRows, error) {
	dmChannelIDs, err := deleteAccountDMChannels(ctx, tx, userID)
	if err != nil {
		return erasedRows{}, err
	}
	// Again here, for a picture linked to a webhook after the drain ran.
	if err := erasureKeepWebhookPictures(ctx, tx, userID); err != nil {
		return erasedRows{}, err
	}
	files, err := erasureCollectFiles(ctx, tx, userID)
	if err != nil {
		return erasedRows{}, err
	}
	var has int
	switch err := tx.QueryRowContext(ctx, `SELECT 1 FROM messages WHERE user_id = ? LIMIT 1`, userID).Scan(&has); {
	case err == nil:
		if err := erasureReverseMentionCounts(ctx, tx, userID); err != nil {
			return erasedRows{}, err
		}
	case errors.Is(err, sql.ErrNoRows):
	default:
		return erasedRows{}, fmt.Errorf("EraseAccount remaining messages: %w", err)
	}
	if err := erasureDeleteLockouts(ctx, tx, userID, username); err != nil {
		return erasedRows{}, err
	}
	voiceStatuses, err := erasureClearVoiceStatuses(ctx, tx, userID)
	if err != nil {
		return erasedRows{}, err
	}
	tempRooms, err := erasureReleaseTempRooms(ctx, tx, userID)
	if err != nil {
		return erasedRows{}, err
	}
	for _, s := range erasureStatements {
		if _, err := tx.ExecContext(ctx, s.query, userID); err != nil {
			return erasedRows{}, fmt.Errorf("EraseAccount %s: %w", s.label, err)
		}
	}
	// Replay events naming the subject: the drain took every one from before the
	// lock, so this sweeps rows written since (the job's created_at is the lock's
	// time, and its index turns the JSON predicate's scan into a range).
	// PurgeUserFromReplay deletes them again after the member_ban.
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM events WHERE created_at >= (SELECT created_at FROM erasure_jobs WHERE id = ?2) AND `+EventNamesUserPredicate,
		userID, jobID); err != nil {
		return erasedRows{}, fmt.Errorf("EraseAccount events: %w", err)
	}
	assetFiles, err := erasureReassignAssets(ctx, tx, userID)
	if err != nil {
		return erasedRows{}, err
	}
	files = append(files, assetFiles...)
	closed, err := deleteAccountCloseDMChannels(ctx, tx, userID, dmChannelIDs)
	if err != nil {
		return erasedRows{}, err
	}
	if err := erasureUnlinkPrincipalRows(ctx, tx, userID, subjectToken); err != nil {
		return erasedRows{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, userID); err != nil {
		return erasedRows{}, fmt.Errorf("EraseAccount users: %w", err)
	}
	return erasedRows{files: files, closedDMs: closed, voiceStatuses: voiceStatuses, tempRooms: tempRooms}, nil
}

// erasureClearVoiceStatuses clears the status line of every voice channel session the subject
// set last (class 19a). The users delete would only SET NULL status_by and leave the text, which
// ready keeps showing while the channel stays occupied. rev rises so a client keeps the cleared
// frame over the one it has. Returns the sessions as written, for the post-commit broadcast.
func erasureClearVoiceStatuses(ctx context.Context, tx *sql.Tx, userID int64) ([]VoiceChannelSession, error) {
	rows, err := tx.QueryContext(ctx,
		`UPDATE voice_channel_sessions SET status = '', status_by = NULL, rev = rev + 1 WHERE status_by = ?
		 RETURNING channel_id, started_at, status, status_by, rev`, userID)
	if err != nil {
		return nil, fmt.Errorf("EraseAccount voice channel status: %w", err)
	}
	defer rows.Close()
	var out []VoiceChannelSession
	for rows.Next() {
		var r dbgen.VoiceChannelSession
		if err := rows.Scan(&r.ChannelID, &r.StartedAt, &r.Status, &r.StatusBy, &r.Rev); err != nil {
			return nil, fmt.Errorf("EraseAccount voice channel status scan: %w", err)
		}
		out = append(out, voiceChannelSessionFrom(r))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("EraseAccount voice channel status rows: %w", err)
	}
	return out, nil
}

// ErasedTempRoomName is what a join-to-create room the erased subject owned is renamed to: its name was made
// from their display name or typed by them.
const ErasedTempRoomName = "Voice room"

// erasureReleaseTempRooms renames the join-to-create room the subject owns and cuts the owner link (class
// 19b). The users delete would only SET NULL temp_owner_id and keep the name while others are still in the
// room; it is still deleted once empty. Runs before that delete so temp_owner_id still matches. Returns the
// rooms' ids for the post-commit channel_update.
func erasureReleaseTempRooms(ctx context.Context, tx *sql.Tx, userID int64) ([]int64, error) {
	type room struct {
		id       int64
		category sql.NullInt64
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, category_id FROM channels WHERE temp_owner_id = ?`, userID)
	if err != nil {
		return nil, fmt.Errorf("EraseAccount temp rooms: %w", err)
	}
	var rooms []room
	for rows.Next() {
		var r room
		if err := rows.Scan(&r.id, &r.category); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("EraseAccount temp rooms scan: %w", err)
		}
		rooms = append(rooms, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, fmt.Errorf("EraseAccount temp rooms rows: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("EraseAccount temp rooms close: %w", err)
	}
	ids := make([]int64, 0, len(rooms))
	for _, r := range rooms {
		name, err := erasedTempRoomName(ctx, tx, r.id, r.category)
		if err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE channels SET name = ?, temp_owner_id = NULL WHERE id = ?`, name, r.id); err != nil {
			return nil, fmt.Errorf("EraseAccount temp room %d: %w", r.id, err)
		}
		ids = append(ids, r.id)
	}
	return ids, nil
}

// erasedTempRoomName is ErasedTempRoomName, or "Voice room 2", "Voice room 3" and on when a voice channel in
// the room's category already has that name, so the sidebar never shows two channels it cannot tell apart.
func erasedTempRoomName(ctx context.Context, tx *sql.Tx, roomID int64, category sql.NullInt64) (string, error) {
	rows, err := tx.QueryContext(ctx,
		`SELECT name FROM channels WHERE type = 'voice' AND category_id IS ? AND id != ?`, category, roomID)
	if err != nil {
		return "", fmt.Errorf("EraseAccount temp room names: %w", err)
	}
	defer rows.Close()
	taken := map[string]bool{}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return "", fmt.Errorf("EraseAccount temp room names scan: %w", err)
		}
		taken[strings.ToLower(strings.TrimSpace(n))] = true
	}
	if err := rows.Err(); err != nil {
		return "", fmt.Errorf("EraseAccount temp room names rows: %w", err)
	}
	for n := 1; n < 1000; n++ {
		name := ErasedTempRoomName
		if n > 1 {
			name = fmt.Sprintf("%s %d", ErasedTempRoomName, n)
		}
		if !taken[strings.ToLower(name)] {
			return name, nil
		}
	}
	return fmt.Sprintf("%s %d", ErasedTempRoomName, roomID), nil
}

func uniqueNames(names []string) []string {
	out := slices.Clone(names)
	slices.Sort(out)
	out = slices.Compact(out)
	if out == nil {
		return []string{}
	}
	return out
}
