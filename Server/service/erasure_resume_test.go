package service

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// failDrain makes the drain stage fail: seedErasureMember's subject uploaded
// two attachments, and the stage that deletes them runs after the lock.
const failDrainTrigger = `CREATE TRIGGER fail_drain BEFORE DELETE ON attachments BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`

func installFailDrain(t *testing.T, database *db.DB) {
	t.Helper()
	if _, err := database.ExecContext(context.Background(), failDrainTrigger); err != nil {
		t.Fatalf("install fault: %v", err)
	}
}

func clearFailDrain(t *testing.T, database *db.DB) {
	t.Helper()
	if _, err := database.ExecContext(context.Background(), `DROP TRIGGER fail_drain`); err != nil {
		t.Fatalf("drop fault: %v", err)
	}
}

func countBans(hub *recordingErasureHub) int {
	n := 0
	for _, c := range hub.calls {
		if strings.HasPrefix(c, "ban:") {
			n++
		}
	}
	return n
}

func accountGone(t *testing.T, database *db.DB, uid int64) bool {
	t.Helper()
	u := mustGetUserByID(t, database, uid)
	return u == nil
}

// A stage that fails after the lock does not fail the erasure: Erase answers
// ErrErasureInProgress, keeps the marker pending, wakes the maintenance loop,
// and the next Resume completes the job. The member_ban goes out once, at
// completion.
func TestErasureService_FailureAfterLockResumesOnTick(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	ctx := context.Background()
	dir := t.TempDir()
	uid, files := seedErasureMember(ctx, t, database, dir)
	markers := newTestMarkers(t)
	hub := &recordingErasureHub{}
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))
	svc.SetMarkers(markers)
	svc.SetHub(hub)
	installFailDrain(t, database)

	err := svc.Erase(ctx, uid)
	if !errors.Is(err, ErrErasureInProgress) {
		t.Fatalf("Erase with a failing drain = %v, want ErrErasureInProgress", err)
	}
	if m, _ := markers.Markers(ctx); len(m) != 1 || m[0].State != db.MarkerPending {
		t.Fatalf("markers after the failed drain = %+v, want one pending (it must not be discarded)", m)
	}
	select {
	case <-svc.WakeCh():
	default:
		t.Error("Erase left work for the maintenance loop and did not wake it")
	}
	if accountGone(t, database, uid) {
		t.Fatal("the account is gone though the drain failed")
	}
	if got := fmt.Sprint(hub.calls); got != fmt.Sprintf("[disconnect:%d]", uid) {
		t.Errorf("hub calls before completion = %s, want only the disconnect (no member_ban yet)", got)
	}
	for _, f := range files {
		if !fileExists(t, filepath.Join(dir, f)) {
			t.Errorf("%s removed while the erasure was unfinished", f)
		}
	}
	if done, err := svc.Resume(ctx); done != 0 || err == nil {
		t.Errorf("Resume with the fault still there = %d, %v; want 0 and an error, the job staying queued", done, err)
	}

	clearFailDrain(t, database)
	if done, err := svc.Resume(ctx); done != 1 || err != nil {
		t.Fatalf("Resume = %d, %v; want 1", done, err)
	}
	if !accountGone(t, database, uid) {
		t.Error("the account survived the resumed erasure")
	}
	if n := countBans(hub); n != 1 {
		t.Errorf("member_ban broadcasts = %d (%v), want exactly 1, at completion", n, hub.calls)
	}
	if m, _ := markers.Markers(ctx); len(m) != 1 || m[0].State != db.MarkerRecorded {
		t.Errorf("markers after completion = %+v, want one recorded", m)
	}
	for _, f := range files {
		if fileExists(t, filepath.Join(dir, f)) {
			t.Errorf("%s still on disk after completion", f)
		}
	}
	if done, err := svc.Resume(ctx); done != 0 || err != nil {
		t.Errorf("second Resume = %d, %v; want nothing left", done, err)
	}
	if n := countBans(hub); n != 1 {
		t.Errorf("member_ban broadcasts after the second Resume = %d, want still 1", n)
	}
}

// The routes report success for an erasure that is committed to but not
// finished.
func TestAuthService_DeleteAccountReportsSuccessWhileInProgress(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	ctx := context.Background()
	dir := t.TempDir()
	uid, _ := seedErasureMember(ctx, t, database, dir)
	hash, _ := auth.HashPassword("correct horse battery")
	mustDo(t, "UpdateUserPassword", database.UpdateUserPassword(ctx, uid, hash))
	user, _ := database.GetUserByID(ctx, uid)
	shared := NewErasureService(database)
	shared.SetFiles(newTestStorage(t, dir))
	svc := NewAuthService(database, auth.NewRateLimiter(), make([]byte, 32), &recordingBanBroadcaster{})
	svc.UseErasure(shared)
	installFailDrain(t, database)

	if err := svc.DeleteAccount(ctx, sessionPrincipal(user), "correct horse battery", ""); err != nil {
		t.Fatalf("DeleteAccount with the erasure in progress = %v, want success", err)
	}
	clearFailDrain(t, database)
	if done, err := shared.Resume(ctx); done != 1 || err != nil {
		t.Fatalf("Resume = %d, %v", done, err)
	}
	if !accountGone(t, database, uid) {
		t.Error("the account survived")
	}
}

// Edge case 1 at the service level: the process dies with a pending marker
// and a queued job. On restart ReplayMarkers finishes the database half and
// Resume the files; the marker ends recorded.
func TestErasureService_CrashMidErasureCompletesOnRestart(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(t.TempDir(), "main.sqlite")
	database, err := db.Open(dbPath)
	mustDo(t, "Open", err)
	mustDo(t, "Migrate", db.Migrate(database))
	uid, files := seedErasureMember(ctx, t, database, dir)
	markers := newTestMarkers(t)
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))
	svc.SetMarkers(markers)
	installFailDrain(t, database)
	if err := svc.Erase(ctx, uid); !errors.Is(err, ErrErasureInProgress) {
		t.Fatalf("Erase = %v, want ErrErasureInProgress", err)
	}
	mustDo(t, "Close", database.Close())

	reopened := openFileDB(t, dbPath)
	t.Cleanup(func() { _ = reopened.Close() })
	clearFailDrain(t, reopened)
	restarted := NewErasureService(reopened)
	restarted.SetFiles(newTestStorage(t, dir))
	restarted.SetMarkers(markers)
	report, err := restarted.ReplayMarkers(ctx)
	if err != nil || report.Erased != 1 {
		t.Fatalf("ReplayMarkers = %+v, %v; want the locked account erased", report, err)
	}
	if !accountGone(t, reopened, uid) {
		t.Fatal("the account survived the restart replay")
	}
	if m, _ := markers.Markers(ctx); len(m) != 1 || m[0].State != db.MarkerRecorded {
		t.Errorf("markers after the replay = %+v, want one recorded", m)
	}
	// The replay runs the file half itself (eraseForReplay); Resume has
	// nothing left and must not undo or repeat any of it.
	if done, err := restarted.Resume(ctx); done != 0 || err != nil {
		t.Fatalf("Resume after the replay = %d, %v; want nothing left", done, err)
	}
	for _, f := range files {
		if fileExists(t, filepath.Join(dir, f)) {
			t.Errorf("%s still on disk after the restart", f)
		}
	}
	var rows int
	if err := reopened.QueryRowContext(ctx, `SELECT COUNT(*) FROM erasure_jobs WHERE user_id = ?`, uid).Scan(&rows); err != nil || rows != 1 {
		t.Errorf("erasure_jobs rows = %d (%v), want exactly one", rows, err)
	}
}

// Past the inline budget Erase hands the rest to the maintenance loop and
// reports in-progress; nothing is lost and Resume completes it.
func TestErasureService_InlineBudgetHandsOffToResume(t *testing.T) {
	defer func(prev time.Duration) { eraseInlineBudget = prev }(eraseInlineBudget)
	eraseInlineBudget = -time.Second
	database := newTestDB(t)
	ctx := context.Background()
	dir := t.TempDir()
	uid, files := seedErasureMember(ctx, t, database, dir)
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))

	if err := svc.Erase(ctx, uid); !errors.Is(err, ErrErasureInProgress) {
		t.Fatalf("Erase past the budget = %v, want ErrErasureInProgress", err)
	}
	select {
	case <-svc.WakeCh():
	default:
		t.Error("no wake after the budget ran out")
	}
	svc.RequestResume()
	svc.RequestResume() // a wake while one is pending is the same wake
	<-svc.WakeCh()
	select {
	case <-svc.WakeCh():
		t.Error("two requests queued two wakes")
	default:
	}
	if done, err := svc.Resume(ctx); done != 1 || err != nil {
		t.Fatalf("Resume = %d, %v", done, err)
	}
	if !accountGone(t, database, uid) {
		t.Error("the account survived")
	}
	for _, f := range files {
		if fileExists(t, filepath.Join(dir, f)) {
			t.Errorf("%s still on disk", f)
		}
	}
}

// A user an Erase or Resume is already driving is skipped by the other, and a
// queued job is never run as if its database half were finished.
func TestErasureService_InFlightUserIsNotDrivenTwice(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	ctx := context.Background()
	dir := t.TempDir()
	uid, _ := seedErasureMember(ctx, t, database, dir)
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))
	job, err := database.EraseAccountLock(ctx, uid, true)
	mustDo(t, "EraseAccountLock", err)
	if err := svc.runJob(ctx, job); err == nil {
		t.Error("runJob accepted a queued job")
	}

	if !svc.claim(uid) {
		t.Fatal("first claim refused")
	}
	if svc.claim(uid) {
		t.Fatal("second claim granted")
	}
	if err := svc.Erase(ctx, uid); !errors.Is(err, ErrErasureInProgress) {
		t.Errorf("Erase of a user being driven = %v, want ErrErasureInProgress", err)
	}
	if done, err := svc.Resume(ctx); done != 0 || err != nil {
		t.Errorf("Resume over a user being driven = %d, %v; want it skipped", done, err)
	}
	if accountGone(t, database, uid) {
		t.Fatal("the account was erased by someone who did not hold the claim")
	}
	svc.release(uid)
	if done, err := svc.Resume(ctx); done != 1 || err != nil {
		t.Fatalf("Resume after the release = %d, %v", done, err)
	}
	if !accountGone(t, database, uid) {
		t.Error("the account survived")
	}
}

// The wake Erase sends must find the user already released: a loop that
// resumes the moment it is woken completes the job without waiting for a
// tick, and a skip for a live holder does not wake the loop again.
func TestErasureService_WakeFindsTheUserReleased(t *testing.T) {
	defer func(prev time.Duration) { eraseInlineBudget = prev }(eraseInlineBudget)
	eraseInlineBudget = -time.Second
	database := newTestDB(t)
	ctx, cancel := context.WithCancel(t.Context())
	dir := t.TempDir()
	uid, _ := seedErasureMember(ctx, t, database, dir)
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))

	// A stand-in for the maintenance loop: resume on every wake, no ticker.
	loopDone := make(chan struct{})
	go func() {
		defer close(loopDone)
		for {
			select {
			case <-svc.WakeCh():
				_, _ = svc.Resume(ctx)
			case <-ctx.Done():
				return
			}
		}
	}()
	defer func() {
		cancel()
		<-loopDone
	}()

	if err := svc.Erase(ctx, uid); !errors.Is(err, ErrErasureInProgress) {
		t.Fatalf("Erase = %v, want ErrErasureInProgress", err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for !accountGone(t, database, uid) {
		if time.Now().After(deadline) {
			t.Fatal("the woken loop did not complete the erasure without a tick")
		}
		time.Sleep(10 * time.Millisecond)
	}

	// A queued job skipped for a live claim does not re-arm the wake: the
	// holder wakes the loop when it lets go, and a self-wake would spin.
	uid2, _ := seedSecondMember(t, database)
	if _, err := database.EraseAccountLock(ctx, uid2, true); err != nil {
		t.Fatal(err)
	}
	if !svc.claim(uid2) {
		t.Fatal("claim refused")
	}
	cancel()
	<-loopDone
	select {
	case <-svc.WakeCh():
	default:
	}
	if done, err := svc.Resume(context.Background()); done != 0 || err != nil {
		t.Fatalf("Resume = %d, %v", done, err)
	}
	select {
	case <-svc.WakeCh():
		t.Error("a queued job skipped for a live claim re-armed the wake")
	default:
	}
	svc.release(uid2)
}

func seedSecondMember(t *testing.T, database *db.DB) (int64, error) {
	t.Helper()
	uid := mustCreateUser(t, database, "second-member", "hash", 4)
	return uid, nil
}

// seedErasureMemberWithOpenDM seeds an erasable member sharing an open 1:1 DM with a survivor.
func seedErasureMemberWithOpenDM(t *testing.T) (database *db.DB, ctx context.Context, dir string, uid, other int64, dm *db.Channel) {
	t.Helper()
	database = newTestDB(t)
	ctx = context.Background()
	dir = t.TempDir()
	uid, _ = seedErasureMember(ctx, t, database, dir)
	other, err := database.CreateUser(ctx, "erasure-survivor", "hash", 4)
	mustDo(t, "CreateUser", err)
	dm, _, err = database.GetOrCreateDMChannel(ctx, uid, other)
	mustDo(t, "GetOrCreateDMChannel", err)
	_, err = database.OpenDM(ctx, other, dm.ID)
	mustDo(t, "OpenDM", err)
	return database, ctx, dir, uid, other, dm
}

// Once the erasure commits, connected clients are told what it removed with the frames that
// already mean it: the subject's newest messages leave their channels, and the survivor of a
// 1:1 DM loses that conversation from the sidebar.
func TestErasureService_AnnouncesWhatTheErasureRemoved(t *testing.T) {
	t.Parallel()
	database, ctx, dir, uid, other, dm := seedErasureMemberWithOpenDM(t)
	dmMsg, err := database.CreateMessage(ctx, dm.ID, uid, "hello", nil)
	mustDo(t, "CreateMessage", err)
	hub := &recordingErasureHub{}
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))
	svc.SetHub(hub)

	mustDo(t, "Erase", svc.Erase(ctx, uid))

	if got := hub.bulkDeleted[dm.ID]; len(got) != 1 || got[0] != dmMsg {
		t.Errorf("bulk deleted in the DM = %v, want [%d]", got, dmMsg)
	}
	if want := fmt.Sprintf("%d:%d", other, dm.ID); len(hub.dmCloses) != 1 || hub.dmCloses[0] != want {
		t.Errorf("dm closes = %v, want [%s]", hub.dmCloses, want)
	}
}

// eraseWithRecordingHub erases uid through a runner with a recording hub and returns the hub.
func eraseWithRecordingHub(ctx context.Context, t *testing.T, database *db.DB, dir string, uid int64) *recordingErasureHub {
	t.Helper()
	hub := &recordingErasureHub{}
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))
	svc.SetHub(hub)
	mustDo(t, "Erase", svc.Erase(ctx, uid))
	return hub
}

// A voice channel status line the subject set is cleared by the erasure, and the channel's
// viewers are sent the cleared session (rev raised) so it leaves their channel list without a
// reconnect. Another member keeps the channel occupied, so ready would otherwise still list it.
func TestErasureService_AnnouncesTheClearedVoiceStatus(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	ctx := context.Background()
	dir := t.TempDir()
	uid, _ := seedErasureMember(ctx, t, database, dir)
	other, err := database.CreateUser(ctx, "erasure-voice-bystander", "hash", 4)
	mustDo(t, "CreateUser", err)
	vc, err := database.CreateChannel(ctx, "erasure-voice", "voice", "", "", 0)
	mustDo(t, "CreateChannel", err)
	for _, u := range []int64{uid, other} {
		_, err := database.ExecContext(ctx, `INSERT INTO voice_states (user_id, channel_id, joined_at) VALUES (?, ?, datetime('now'))`, u, vc)
		mustDo(t, "seed voice state", err)
	}
	set, err := database.SetVoiceChannelStatus(ctx, uid, vc, "subject status")
	mustDo(t, "SetVoiceChannelStatus", err)
	hub := eraseWithRecordingHub(ctx, t, database, dir, uid)

	if len(hub.voiceSessions) != 1 {
		t.Fatalf("voice session notices = %+v, want one", hub.voiceSessions)
	}
	got := hub.voiceSessions[0]
	if got.ChannelID != vc || got.Status != "" || got.StatusBy != nil || got.Rev <= set.Rev {
		t.Errorf("notice = %+v, want channel %d cleared with rev above %d", got, vc, set.Rev)
	}
	sessions, err := database.GetOccupiedVoiceChannelSessions(ctx)
	mustDo(t, "GetOccupiedVoiceChannelSessions", err)
	if len(sessions) != 1 || sessions[0].Status != "" || sessions[0].Rev != got.Rev {
		t.Errorf("occupied sessions after erasure = %+v, want the cleared one", sessions)
	}
}

// A join-to-create room the subject owned is renamed and loses its owner, and the channel's viewers are sent
// its channel_update, while a bystander is still in it.
func TestErasureService_AnnouncesTheRenamedTempRoom(t *testing.T) {
	t.Parallel()
	database := newTestDB(t)
	ctx := context.Background()
	dir := t.TempDir()
	uid, _ := seedErasureMember(ctx, t, database, dir)
	res, err := database.ExecContext(ctx, `INSERT INTO channels (name, type, temp_room, temp_owner_id) VALUES ('erasure-member''s room', 'voice', 1, ?)`, uid)
	mustDo(t, "seed temp room", err)
	room, err := res.LastInsertId()
	mustDo(t, "LastInsertId", err)
	hub := eraseWithRecordingHub(ctx, t, database, dir, uid)

	if len(hub.channelUpdates) != 1 || hub.channelUpdates[0] != room {
		t.Errorf("channel updates = %v, want [%d]", hub.channelUpdates, room)
	}
	ch, err := database.GetChannel(ctx, room)
	mustDo(t, "GetChannel", err)
	if ch == nil || ch.Name != db.ErasedTempRoomName || ch.TempOwnerID != 0 || !ch.TempRoom {
		t.Errorf("room after erasure = %+v, want a temp room named %q with no owner", ch, db.ErasedTempRoomName)
	}
}

// A job resumed by the maintenance loop (after a crash or a failed stage) has no lock-stage
// snapshot: it still closes the DM, and sends no message ids it does not have.
func TestErasureService_ResumedJobStillClosesTheDM(t *testing.T) {
	t.Parallel()
	database, ctx, dir, uid, other, dm := seedErasureMemberWithOpenDM(t)
	hub := &recordingErasureHub{}
	svc := NewErasureService(database)
	svc.SetFiles(newTestStorage(t, dir))
	svc.SetHub(hub)
	installFailDrain(t, database)
	if err := svc.Erase(ctx, uid); !errors.Is(err, ErrErasureInProgress) {
		t.Fatalf("Erase with a failing drain = %v, want ErrErasureInProgress", err)
	}
	if len(hub.dmCloses) != 0 {
		t.Fatalf("dm closed before the erasure committed: %v", hub.dmCloses)
	}
	clearFailDrain(t, database)

	if _, err := svc.Resume(ctx); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	if want := fmt.Sprintf("%d:%d", other, dm.ID); len(hub.dmCloses) != 1 || hub.dmCloses[0] != want {
		t.Errorf("dm closes after resume = %v, want [%s]", hub.dmCloses, want)
	}
	if len(hub.bulkDeleted) != 0 {
		t.Errorf("resumed job named messages it never snapshotted: %v", hub.bulkDeleted)
	}
}
