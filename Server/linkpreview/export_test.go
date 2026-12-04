package linkpreview

import (
	"context"
	"fmt"
	"os"

	"github.com/J3vb/OwnCord/Server/syncutil"
)

// PutImage stores thumbnail bytes without a card and returns their hash, through the same
// stage-and-publish steps PutCard uses, but reporting a refused image instead of dropping
// it. The tests use it to drive the image half on its own.
func (s *Store) PutImage(ctx context.Context, data []byte, mime string, width, height int) (string, error) {
	st, err := s.stageImage(data, mime, width, height)
	if err != nil {
		return "", err
	}
	if err := syncutil.LockContext(ctx, &s.mu); err != nil {
		_ = os.Remove(st.tmp)
		return "", fmt.Errorf("waiting for the thumbnail store: %w", err)
	}
	defer s.mu.Unlock()
	return s.publishLocked(ctx, st)
}
