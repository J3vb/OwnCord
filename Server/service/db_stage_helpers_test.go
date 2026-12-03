package service

import (
	"context"
	"fmt"
	"time"

	"github.com/J3vb/OwnCord/Server/db"
)

// incrementMentionCounts seeds one message's mention badges through the batch
// writer the mention worker uses.
func incrementMentionCounts(ctx context.Context, d *db.DB, channelID, msgID int64, userIDs []int64) error {
	if _, err := d.IncrementMentionCountsBatch(ctx, channelID, []db.MentionBatchEntry{{MsgID: msgID, UserIDs: userIDs}}); err != nil {
		return fmt.Errorf("increment mention counts: %w", err)
	}
	return nil
}

// eraseAccountStages runs the three erasure stages Erase drives (the guarded
// lock, an undeadlined drain, the finish) without the file half.
func eraseAccountStages(ctx context.Context, d *db.DB, userID int64, subjectToken string) (*db.ErasureJob, error) {
	if _, err := d.EraseAccountLock(ctx, userID, true); err != nil {
		return nil, fmt.Errorf("erase lock: %w", err)
	}
	if _, err := d.EraseAccountDrain(ctx, userID, time.Time{}); err != nil {
		return nil, fmt.Errorf("erase drain: %w", err)
	}
	job, err := d.EraseAccountFinish(ctx, userID, subjectToken)
	if err != nil {
		return nil, fmt.Errorf("erase finish: %w", err)
	}
	return job, nil
}
