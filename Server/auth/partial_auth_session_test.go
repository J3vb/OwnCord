package auth_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
)

var errSessionStore = errors.New("session store down")

// issueAndFailCompletion issues a challenge for userID, fails its completion in the session
// store, checks the challenge is still live, and returns its token.
func issueAndFailCompletion(t *testing.T, store *auth.PartialAuthStore, userID int64) string {
	t.Helper()
	ctx := context.Background()
	token, err := store.Issue(ctx, userID, "phone", "198.51.100.1")
	mustDo(t, "Issue", err)
	failing := func(context.Context, auth.PartialAuthChallenge) error { return errSessionStore }
	if _, err := store.CompleteWithSession(ctx, token, "sess", failing); !errors.Is(err, errSessionStore) {
		t.Fatalf("CompleteWithSession with a failing store = %v, want errSessionStore", err)
	}
	if _, ok := store.Lookup(ctx, token); !ok {
		t.Fatal("a failed session store spent the challenge")
	}
	return token
}

// The memory-only store keeps a challenge whose session could not be stored, spends it once the
// session is stored, and has nothing to complete after RevokeForUser.
func TestCompleteWithSession_MemoryStore(t *testing.T) {
	ctx := context.Background()
	store := auth.NewPartialAuthStore(time.Minute)
	token := issueAndFailCompletion(t, store, 7)

	var stored auth.PartialAuthChallenge
	ok := func(_ context.Context, c auth.PartialAuthChallenge) error { stored = c; return nil }
	got, err := store.CompleteWithSession(ctx, token, "sess", ok)
	mustDo(t, "CompleteWithSession", err)
	if got.UserID != 7 || stored.UserID != 7 || stored.Device != "phone" || stored.IP != "198.51.100.1" {
		t.Fatalf("completed challenge = %+v, stored with %+v; want user 7 on phone from 198.51.100.1", got, stored)
	}
	if _, err := store.CompleteWithSession(ctx, token, "sess2", ok); !errors.Is(err, auth.ErrPartialAuthChallengeGone) {
		t.Fatalf("second CompleteWithSession = %v, want ErrPartialAuthChallengeGone", err)
	}

	revoked, err := store.Issue(ctx, 7, "phone", "198.51.100.1")
	mustDo(t, "Issue", err)
	mustDo(t, "RevokeForUser", store.RevokeForUser(ctx, 7))
	if _, err := store.CompleteWithSession(ctx, revoked, "sess3", ok); !errors.Is(err, auth.ErrPartialAuthChallengeGone) {
		t.Fatalf("CompleteWithSession after RevokeForUser = %v, want ErrPartialAuthChallengeGone", err)
	}
}

// With the database as persister the claim and the session row commit together.
func TestCompleteWithSession_PersistedClaimsAndStoresSession(t *testing.T) {
	ctx := context.Background()
	database := persistedDB(t)
	store := auth.NewPartialAuthStore(time.Minute).WithPersister(database)
	token, err := store.Issue(ctx, 1, "phone", "198.51.100.2")
	mustDo(t, "Issue", err)

	never := func(context.Context, auth.PartialAuthChallenge) error {
		t.Fatal("create ran although the persister stores the session itself")
		return nil
	}
	got, err := store.CompleteWithSession(ctx, token, "persisted-sess", never)
	mustDo(t, "CompleteWithSession", err)
	if got.UserID != 1 || got.Device != "phone" || got.IP != "198.51.100.2" {
		t.Fatalf("completed challenge = %+v, want user 1 on phone from 198.51.100.2", got)
	}
	sess, err := database.GetSessionByTokenHash(ctx, "persisted-sess")
	mustDo(t, "GetSessionByTokenHash", err)
	if sess == nil || sess.UserID != 1 {
		t.Fatalf("stored session = %+v, want one for user 1", sess)
	}
	if _, ok := store.Lookup(ctx, token); ok {
		t.Fatal("the challenge outlived its completion")
	}
	if _, err := store.CompleteWithSession(ctx, token, "persisted-sess-2", never); !errors.Is(err, auth.ErrPartialAuthChallengeGone) {
		t.Fatalf("second CompleteWithSession = %v, want ErrPartialAuthChallengeGone", err)
	}
}

// claimlessPersister hides the database's one-transaction claim, as an older persister would.
type claimlessPersister struct{ auth.SecondFactorPersister }

// Without the one-transaction claim, a failed session store puts the claimed challenge back.
func TestCompleteWithSession_PersisterWithoutClaimRestores(t *testing.T) {
	store := auth.NewPartialAuthStore(time.Minute).WithPersister(claimlessPersister{persistedDB(t)})
	issueAndFailCompletion(t, store, 2)
}

// With the database as persister a challenge is issued only while the account still holds the
// password hash and second-factor secret the sign-in checked; the memory-only store issues as
// Issue does.
func TestIssueForCredentials(t *testing.T) {
	ctx := context.Background()
	database := persistedDB(t)
	secret := "sealed"
	mustDo(t, "UpdateUserTOTPSecret", database.UpdateUserTOTPSecret(ctx, 1, &secret))
	store := auth.NewPartialAuthStore(time.Minute).WithPersister(database)

	token, err := store.IssueForCredentials(ctx, 1, "phone", "198.51.100.3", "x", &secret)
	mustDo(t, "IssueForCredentials", err)
	if c, ok := store.Lookup(ctx, token); !ok || c.UserID != 1 || c.Device != "phone" || c.IP != "198.51.100.3" {
		t.Fatalf("issued challenge = %+v, %v; want user 1 on phone from 198.51.100.3", c, ok)
	}
	if _, err := store.IssueForCredentials(ctx, 1, "phone", "198.51.100.3", "older-hash", &secret); !errors.Is(err, auth.ErrPartialAuthCredentialsChanged) {
		t.Fatalf("IssueForCredentials on a replaced hash = %v, want ErrPartialAuthCredentialsChanged", err)
	}
	other := "other"
	if _, err := store.IssueForCredentials(ctx, 1, "phone", "198.51.100.3", "x", &other); !errors.Is(err, auth.ErrPartialAuthCredentialsChanged) {
		t.Fatalf("IssueForCredentials on a replaced secret = %v, want ErrPartialAuthCredentialsChanged", err)
	}

	memory := auth.NewPartialAuthStore(time.Minute)
	memToken, err := memory.IssueForCredentials(ctx, 7, "phone", "198.51.100.3", "x", &secret)
	mustDo(t, "IssueForCredentials (memory)", err)
	if _, ok := memory.Lookup(ctx, memToken); !ok {
		t.Fatal("the memory-only store did not keep the challenge")
	}
}
