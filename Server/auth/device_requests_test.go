package auth

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type deviceClock struct{ at time.Time }

func (c *deviceClock) now() time.Time { return c.at }

func newTestDeviceRequests() (*DeviceRequestStore, *deviceClock) {
	clock := &deviceClock{at: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)}
	return NewDeviceRequestStore(clock.now), clock
}

var (
	testPhone    = NewDevice{Device: "phone", IP: "198.51.100.7"}
	testApprover = DeviceApprover{UserID: 7, SessionID: 70, Username: "ann", IP: "203.0.113.5"}
)

func mustOpenByDevice(t *testing.T, s *DeviceRequestStore, ipKey string, perIP int) (code, secret string) {
	t.Helper()
	code, secret, _, err := s.OpenByDevice(testPhone, ipKey, perIP)
	if err != nil {
		t.Fatalf("OpenByDevice: %v", err)
	}
	return code, secret
}

func mustPoll(t *testing.T, s *DeviceRequestStore, secret string, want DeviceRequestStatus) DevicePoll {
	t.Helper()
	poll, err := s.Poll(secret)
	if err != nil || poll.Status != want {
		t.Fatalf("Poll = %+v, %v, want status %q", poll, err, want)
	}
	return poll
}

// scanned opens a request from a device, scans it and returns what each side needs.
func scanned(t *testing.T, s *DeviceRequestStore) (id, secret, number string) {
	t.Helper()
	code, secret := mustOpenByDevice(t, s, "ip", 20)
	view, err := s.Scan(code, testApprover)
	if err != nil {
		t.Fatalf("Scan: %v", err)
	}
	return view.ID, secret, mustPoll(t, s, secret, DeviceConfirm).Number
}

func TestDeviceRequests_ScannedCode(t *testing.T) {
	t.Parallel()
	s, _ := newTestDeviceRequests()
	code, secret := mustOpenByDevice(t, s, "ip", 20)
	mustPoll(t, s, secret, DeviceWaiting)
	if _, _, err := s.Claim(code, testPhone); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Claim of a new device's own code = %v, want ErrDeviceRequestGone", err)
	}

	view, err := s.Scan(code, testApprover)
	if err != nil || view.NewDevice != testPhone || view.Status != DeviceConfirm {
		t.Fatalf("Scan = %+v, %v", view, err)
	}
	if _, err := s.Scan(code, testApprover); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("second Scan = %v, want ErrDeviceRequestGone", err)
	}
	poll := mustPoll(t, s, secret, DeviceConfirm)
	if len(poll.Number) != 2 || poll.Username != "ann" {
		t.Fatalf("poll after the scan = %+v, want a two-digit number and the approver's name", poll)
	}
	if _, err := s.View(view.ID, 71); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("View by another session = %v, want ErrDeviceRequestGone", err)
	}
	if err := s.Approve(view.ID, 71, poll.Number, "hash", nil); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Approve by another session = %v, want ErrDeviceRequestGone", err)
	}
	secretTOTP := "sealed"
	if err := s.Approve(view.ID, 70, poll.Number, "hash", &secretTOTP); err != nil {
		t.Fatalf("Approve: %v", err)
	}
	if err := s.Approve(view.ID, 70, poll.Number, "later", nil); err != nil {
		t.Fatalf("Approve again: %v", err)
	}

	grant := mustPoll(t, s, secret, DeviceApproved).Grant
	if grant == nil || grant.PasswordHash != "hash" || grant.TOTPSecret != &secretTOTP || grant.Approver != testApprover || grant.NewDevice != testPhone {
		t.Fatalf("grant = %+v", grant)
	}
	if again := mustPoll(t, s, secret, DeviceWaiting); again.Grant != nil {
		t.Fatal("a second poll got a grant while the first was being written")
	}
	if view, err := s.View(view.ID, 70); err != nil || view.Status != DeviceApproved {
		t.Fatalf("View while collecting = %+v, %v, want approved", view, err)
	}
	s.Finish(secret, 900)
	if view, err := s.View(view.ID, 70); err != nil || view.Status != DeviceDone {
		t.Fatalf("View after Finish = %+v, %v, want done", view, err)
	}
	if replay := mustPoll(t, s, secret, DeviceApproved).Grant; replay == nil || replay.SessionID != 900 {
		t.Fatalf("replayed grant = %+v, want the session it replaces", replay)
	}
}

func TestDeviceRequests_ClaimedCode(t *testing.T) {
	t.Parallel()
	s, _ := newTestDeviceRequests()
	id, code, _, err := s.OpenByApprover(testApprover)
	if err != nil {
		t.Fatalf("OpenByApprover: %v", err)
	}
	if view, err := s.View(id, 70); err != nil || view.Status != DeviceWaiting || view.NewDevice != (NewDevice{}) {
		t.Fatalf("View before the claim = %+v, %v", view, err)
	}
	if err := s.Approve(id, 70, "", "hash", nil); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Approve before the claim = %v, want ErrDeviceRequestGone", err)
	}
	if _, err := s.Scan(code, testApprover); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Scan of an approver's code = %v, want ErrDeviceRequestGone", err)
	}
	secret, poll, err := s.Claim(code, testPhone)
	if err != nil || poll.Number == "" || poll.Username != "ann" {
		t.Fatalf("Claim = %+v, %v", poll, err)
	}
	if got := mustPoll(t, s, secret, DeviceConfirm); got.Number != poll.Number {
		t.Fatalf("poll number = %q, want the claimed %q", got.Number, poll.Number)
	}
}

func TestDeviceRequests_OneClaimWins(t *testing.T) {
	t.Parallel()
	s, _ := newTestDeviceRequests()
	_, code, _, err := s.OpenByApprover(testApprover)
	if err != nil {
		t.Fatalf("OpenByApprover: %v", err)
	}
	var won atomic.Int32
	var wg sync.WaitGroup
	for range 16 {
		wg.Go(func() {
			if _, _, err := s.Claim(code, testPhone); err == nil {
				won.Add(1)
			}
		})
	}
	wg.Wait()
	if won.Load() != 1 {
		t.Fatalf("%d devices claimed one code, want 1", won.Load())
	}
}

func TestDeviceRequests_WrongNumberEndsIt(t *testing.T) {
	t.Parallel()
	s, _ := newTestDeviceRequests()
	id, secret, number := scanned(t, s)
	if err := s.Approve(id, 70, "00", "hash", nil); !errors.Is(err, ErrDeviceRequestNumber) {
		t.Fatalf("wrong number = %v, want ErrDeviceRequestNumber", err)
	}
	if err := s.Approve(id, 70, number, "hash", nil); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("right number after a wrong one = %v, want ErrDeviceRequestGone", err)
	}
	mustPoll(t, s, secret, DeviceRefused)
}

func TestDeviceRequests_Cancel(t *testing.T) {
	t.Parallel()
	s, _ := newTestDeviceRequests()
	id, code, _, err := s.OpenByApprover(testApprover)
	if err != nil {
		t.Fatalf("OpenByApprover: %v", err)
	}
	s.Cancel(id, 71)
	if _, err := s.View(id, 70); err != nil {
		t.Fatalf("another session cancelled it: %v", err)
	}
	s.Cancel(id, 70)
	if _, _, err := s.Claim(code, testPhone); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Claim after Cancel = %v, want ErrDeviceRequestGone", err)
	}

	id, secret, number := scanned(t, s)
	if err := s.Approve(id, 70, number, "hash", nil); err != nil {
		t.Fatalf("Approve: %v", err)
	}
	s.Cancel(id, 70)
	mustPoll(t, s, secret, DeviceRefused)

	id, secret, number = scanned(t, s)
	if err := s.Approve(id, 70, number, "hash", nil); err != nil {
		t.Fatalf("Approve: %v", err)
	}
	mustPoll(t, s, secret, DeviceApproved)
	s.Cancel(id, 70)
	s.Refuse(secret)
	mustPoll(t, s, secret, DeviceRefused)
}

func TestDeviceRequests_Lifetimes(t *testing.T) {
	t.Parallel()
	s, clock := newTestDeviceRequests()
	code, secret := mustOpenByDevice(t, s, "ip", 20)
	clock.at = clock.at.Add(deviceJoinTTL)
	if _, err := s.Scan(code, testApprover); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Scan of an expired code = %v, want ErrDeviceRequestGone", err)
	}
	if _, err := s.Poll(secret); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Poll of an expired request = %v, want ErrDeviceRequestGone", err)
	}

	id, secret, number := scanned(t, s)
	clock.at = clock.at.Add(deviceConfirmTTL - time.Second)
	if err := s.Approve(id, 70, number, "hash", nil); err != nil {
		t.Fatalf("Approve in the last second: %v", err)
	}
	clock.at = clock.at.Add(deviceCollectTTL - time.Second)
	mustPoll(t, s, secret, DeviceApproved)
	clock.at = clock.at.Add(time.Second)
	if _, err := s.Poll(secret); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Poll past the collect time = %v, want ErrDeviceRequestGone", err)
	}
	mustOpenByDevice(t, s, "ip", 20)
	if len(s.byID) != 1 || len(s.byCode) != 1 || len(s.bySecret) != 1 {
		t.Fatalf("entries after a sweep = %d/%d/%d, want 1 each", len(s.byID), len(s.byCode), len(s.bySecret))
	}
}

func TestDeviceRequests_RetryAndCollectBound(t *testing.T) {
	t.Parallel()
	s, _ := newTestDeviceRequests()
	id, secret, number := scanned(t, s)
	if err := s.Approve(id, 70, number, "hash", nil); err != nil {
		t.Fatalf("Approve: %v", err)
	}
	for range maxDeviceCollects + 2 {
		mustPoll(t, s, secret, DeviceApproved)
		s.Retry(secret)
	}
	for range maxDeviceCollects {
		mustPoll(t, s, secret, DeviceApproved)
		s.Finish(secret, 1)
	}
	if _, err := s.Poll(secret); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("Poll past the collect bound = %v, want ErrDeviceRequestGone", err)
	}
}

func TestDeviceRequests_Bounds(t *testing.T) {
	t.Parallel()
	s, clock := newTestDeviceRequests()
	first, firstSecret := mustOpenByDevice(t, s, "a", 2)
	if _, err := s.Scan(first, testApprover); err != nil {
		t.Fatalf("Scan: %v", err)
	}
	second, _ := mustOpenByDevice(t, s, "a", 2)
	clock.at = clock.at.Add(time.Second)
	third, _ := mustOpenByDevice(t, s, "a", 2)
	mustOpenByDevice(t, s, "a", 2)
	mustPoll(t, s, firstSecret, DeviceConfirm)
	if _, err := s.Scan(second, testApprover); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("the oldest unscanned code = %v, want it dropped", err)
	}
	if _, err := s.Scan(third, testApprover); err != nil {
		t.Fatalf("a newer code: %v", err)
	}

	s, clock = newTestDeviceRequests()
	codes := make([]string, 0, maxDeviceRequestsPerUser+1)
	for range maxDeviceRequestsPerUser + 1 {
		_, code, _, err := s.OpenByApprover(testApprover)
		if err != nil {
			t.Fatalf("OpenByApprover: %v", err)
		}
		codes = append(codes, code)
		clock.at = clock.at.Add(time.Second)
	}
	if _, _, err := s.Claim(codes[0], testPhone); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("the user's oldest code = %v, want it dropped", err)
	}
	for _, code := range codes[1:] {
		if _, _, err := s.Claim(code, testPhone); err != nil {
			t.Fatalf("Claim: %v", err)
		}
	}
	if _, _, _, err := s.OpenByApprover(testApprover); !errors.Is(err, ErrDeviceRequestsFull) {
		t.Fatalf("open with every slot in use = %v, want ErrDeviceRequestsFull", err)
	}
}

func TestDeviceRequests_TotalBound(t *testing.T) {
	t.Parallel()
	s, clock := newTestDeviceRequests()
	oldest, _ := mustOpenByDevice(t, s, "first", 20)
	clock.at = clock.at.Add(time.Second)
	codes := make([]string, 0, maxDeviceRequests)
	for range maxDeviceRequests {
		code, _ := mustOpenByDevice(t, s, "many", maxDeviceRequests+1)
		codes = append(codes, code)
	}
	if _, err := s.Scan(oldest, testApprover); !errors.Is(err, ErrDeviceRequestGone) {
		t.Fatalf("the oldest code at the total bound = %v, want it dropped", err)
	}
	for _, code := range codes {
		if _, err := s.Scan(code, testApprover); err != nil {
			t.Fatalf("Scan: %v", err)
		}
	}
	if _, _, _, err := s.OpenByDevice(testPhone, "late", 20); !errors.Is(err, ErrDeviceRequestsFull) {
		t.Fatalf("open with every request in use = %v, want ErrDeviceRequestsFull", err)
	}
	if _, _, _, err := s.OpenByApprover(testApprover); err != nil {
		t.Fatalf("a signed-in device's request must not count: %v", err)
	}
}
