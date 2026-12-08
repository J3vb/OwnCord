package syncutil_test

import (
	"context"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/syncutil"
)

func TestGraceContext_OutlivesItsOwnerForTheGraceOnly(t *testing.T) {
	t.Parallel()
	owner, cancelOwner := context.WithCancel(context.Background())
	wctx, release := syncutil.GraceContext(owner, 20*time.Millisecond, context.Background(), 0)
	defer release()

	cancelOwner()
	if err := wctx.Err(); err != nil {
		t.Fatalf("write context ended with its owner: %v", err)
	}
	select {
	case <-wctx.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("write context outlived its grace")
	}
}

func TestGraceContext_AnOwnerAlreadyGoneStillGetsTheGrace(t *testing.T) {
	t.Parallel()
	owner, cancelOwner := context.WithCancel(context.Background())
	cancelOwner()
	wctx, release := syncutil.GraceContext(owner, time.Hour, context.Background(), 0)
	if err := wctx.Err(); err != nil {
		t.Fatalf("write context for an ended owner is already done: %v", err)
	}
	release()
	if wctx.Err() == nil {
		t.Fatal("release left the write context running")
	}
}

func TestGraceContext_ReleaseBeforeTheOwnerEnds(t *testing.T) {
	t.Parallel()
	wctx, release := syncutil.GraceContext(t.Context(), time.Hour, context.Background(), 0)
	release()
	if wctx.Err() == nil {
		t.Fatal("release left the write context running")
	}
}

func TestGraceContext_EndsAfterStoppingWithTheOwnerLive(t *testing.T) {
	t.Parallel()
	stopping, stop := context.WithCancel(context.Background())
	wctx, release := syncutil.GraceContext(t.Context(), time.Hour, stopping, 20*time.Millisecond)
	defer release()

	stop()
	if err := wctx.Err(); err != nil {
		t.Fatalf("write context ended the moment its writer stopped: %v", err)
	}
	select {
	case <-wctx.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("write context outlived the stop grace with its owner live")
	}
}
