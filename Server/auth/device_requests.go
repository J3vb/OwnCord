package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"time"

	"github.com/J3vb/OwnCord/Server/syncutil"
)

const (
	// deviceJoinTTL is how long a code can be scanned.
	deviceJoinTTL = 2 * time.Minute
	// deviceConfirmTTL is how long the two devices have after the scan.
	deviceConfirmTTL = 3 * time.Minute
	// deviceCollectTTL is the least time the new device has to collect an approved sign-in.
	deviceCollectTTL = time.Minute

	maxDeviceRequestsPerUser = 5
	maxDeviceRequests        = 1000
	// maxDeviceCollects bounds how often one approval can be collected again after a lost reply.
	maxDeviceCollects = 4
)

var (
	// ErrDeviceRequestGone covers an unknown, expired, used or ended request alike.
	ErrDeviceRequestGone = errors.New("device request is gone")
	// ErrDeviceRequestNumber is a wrong number; it ended the request.
	ErrDeviceRequestNumber = errors.New("device request number does not match")
	// ErrDeviceRequestsFull means every slot holds a request somebody is busy with.
	ErrDeviceRequestsFull = errors.New("too many open device requests")
)

// DeviceRequestStatus is what either side of a request is told about it.
type DeviceRequestStatus string

const (
	DeviceWaiting  DeviceRequestStatus = "waiting"
	DeviceConfirm  DeviceRequestStatus = "confirm"
	DeviceApproved DeviceRequestStatus = "approved"
	DeviceDone     DeviceRequestStatus = "done"
	DeviceRefused  DeviceRequestStatus = "refused"
	// deviceCollecting is an approved request whose session is being written; readers see DeviceApproved.
	deviceCollecting DeviceRequestStatus = "collecting"
)

// NewDevice is the side that wants a session.
type NewDevice struct {
	Device string
	IP     string
}

// DeviceApprover is the signed-in side, identified by its session.
type DeviceApprover struct {
	UserID    int64
	SessionID int64
	Username  string
	IP        string
}

// DeviceRequestView is the approver's view. NewDevice and Approver.IP are for showing where the new
// device is; the number is never in it.
type DeviceRequestView struct {
	ID        string
	Status    DeviceRequestStatus
	NewDevice NewDevice
	Approver  DeviceApprover
	ExpiresIn time.Duration
}

// DevicePoll is the new device's view.
type DevicePoll struct {
	Status   DeviceRequestStatus
	Number   string
	Username string
	// Grant is set when this poll must write the session and then call Finish, Retry or Refuse.
	Grant *DeviceGrant
}

// DeviceGrant is one approval as it stood when the number was typed.
type DeviceGrant struct {
	Approver     DeviceApprover
	NewDevice    NewDevice
	PasswordHash string
	TOTPSecret   *string
	// SessionID is the session an earlier collect stored, whose reply was lost; 0 on the first.
	SessionID int64
}

type deviceRequest struct {
	id         string
	codeHash   string
	secretHash string
	// byDevice is whether the new device opened it, rather than the approver.
	byDevice bool
	// ipKey is the rate-limit key of the new device that opened it.
	ipKey    string
	number   string
	status   DeviceRequestStatus
	grant    DeviceGrant
	collects int
	opened   time.Time
	expires  time.Time
}

// idle reports whether nobody is in the middle of it: not scanned yet, or over.
func (r *deviceRequest) idle() bool {
	return r.status == DeviceWaiting || r.status == DeviceDone || r.status == DeviceRefused
}

// DeviceRequestStore holds the open QR code sign-ins: a request pairs a device that wants a session
// with a signed-in one that approves it. It is memory only, so a restart ends every open request.
// Codes and secrets are kept as hashes. No method calls out while holding the lock.
type DeviceRequestStore struct {
	now      func() time.Time
	mu       syncutil.Mutex
	byID     map[string]*deviceRequest
	byCode   map[string]*deviceRequest
	bySecret map[string]*deviceRequest
}

// NewDeviceRequestStore returns an empty store reading the time from now.
func NewDeviceRequestStore(now func() time.Time) *DeviceRequestStore {
	return &DeviceRequestStore{
		now:      now,
		byID:     make(map[string]*deviceRequest),
		byCode:   make(map[string]*deviceRequest),
		bySecret: make(map[string]*deviceRequest),
	}
}

// OpenByDevice starts a request from a device without a session. perIP bounds the unscanned requests of
// one ipKey, whose oldest then makes room. At the total bound the oldest idle request of anyone does.
func (s *DeviceRequestStore) OpenByDevice(dev NewDevice, ipKey string, perIP int) (code, secret string, expiresIn time.Duration, err error) {
	id, code, err := newDeviceKeys()
	if err != nil {
		return "", "", 0, err
	}
	secret, err = GenerateToken()
	if err != nil {
		return "", "", 0, fmt.Errorf("device request secret: %w", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.sweep(now)
	mine := func(r *deviceRequest) bool { return r.byDevice && r.ipKey == ipKey && r.status == DeviceWaiting }
	if s.count(mine) >= perIP {
		s.dropOldest(mine)
	}
	byDevice := func(r *deviceRequest) bool { return r.byDevice }
	if s.count(byDevice) >= maxDeviceRequests &&
		!s.dropOldest(func(r *deviceRequest) bool { return byDevice(r) && r.idle() }) {
		return "", "", 0, ErrDeviceRequestsFull
	}
	s.add(&deviceRequest{
		id: id, codeHash: HashToken(code), secretHash: HashToken(secret), byDevice: true, ipKey: ipKey,
		status: DeviceWaiting, grant: DeviceGrant{NewDevice: dev}, opened: now, expires: now.Add(deviceJoinTTL),
	})
	return code, secret, deviceJoinTTL, nil
}

// OpenByApprover starts a request from a signed-in device. At the per-user bound the oldest idle
// one makes room.
func (s *DeviceRequestStore) OpenByApprover(by DeviceApprover) (id, code string, expiresIn time.Duration, err error) {
	id, code, err = newDeviceKeys()
	if err != nil {
		return "", "", 0, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.sweep(now)
	mine := func(r *deviceRequest) bool { return !r.byDevice && r.grant.Approver.UserID == by.UserID }
	if s.count(mine) >= maxDeviceRequestsPerUser &&
		!s.dropOldest(func(r *deviceRequest) bool { return mine(r) && r.idle() }) {
		return "", "", 0, ErrDeviceRequestsFull
	}
	s.add(&deviceRequest{
		id: id, codeHash: HashToken(code),
		status: DeviceWaiting, grant: DeviceGrant{Approver: by}, opened: now, expires: now.Add(deviceJoinTTL),
	})
	return id, code, deviceJoinTTL, nil
}

// Claim joins a request an approver opened, spending its code, and returns what the new device needs.
func (s *DeviceRequestStore) Claim(code string, dev NewDevice) (secret string, poll DevicePoll, err error) {
	secret, err = GenerateToken()
	if err != nil {
		return "", DevicePoll{}, fmt.Errorf("device request secret: %w", err)
	}
	number, err := newDeviceNumber()
	if err != nil {
		return "", DevicePoll{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.live(s.byCode[HashToken(code)])
	if r == nil || r.byDevice {
		return "", DevicePoll{}, ErrDeviceRequestGone
	}
	r.grant.NewDevice = dev
	r.secretHash = HashToken(secret)
	s.bySecret[r.secretHash] = r
	s.join(r, number)
	return secret, DevicePoll{Status: r.status, Number: r.number, Username: r.grant.Approver.Username}, nil
}

// Scan joins a request a new device opened, spending its code; by becomes the only one who can answer it.
func (s *DeviceRequestStore) Scan(code string, by DeviceApprover) (DeviceRequestView, error) {
	number, err := newDeviceNumber()
	if err != nil {
		return DeviceRequestView{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.live(s.byCode[HashToken(code)])
	if r == nil || !r.byDevice {
		return DeviceRequestView{}, ErrDeviceRequestGone
	}
	r.grant.Approver = by
	s.join(r, number)
	return s.view(r), nil
}

// View returns the request to the session that approves it.
func (s *DeviceRequestStore) View(id string, sessionID int64) (DeviceRequestView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.owned(id, sessionID)
	if r == nil {
		return DeviceRequestView{}, ErrDeviceRequestGone
	}
	return s.view(r), nil
}

// Approve records the account's current credentials when number is the one the new device shows. A
// wrong number ends the request. Approving again with the right number changes nothing.
func (s *DeviceRequestStore) Approve(id string, sessionID int64, number, passwordHash string, totpSecret *string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.owned(id, sessionID)
	if r == nil || r.status == DeviceWaiting || r.status == DeviceRefused {
		return ErrDeviceRequestGone
	}
	matches := subtle.ConstantTimeCompare([]byte(number), []byte(r.number)) == 1
	if r.status != DeviceConfirm {
		if !matches {
			return ErrDeviceRequestGone
		}
		return nil
	}
	if !matches {
		r.status = DeviceRefused
		return ErrDeviceRequestNumber
	}
	r.status = DeviceApproved
	r.grant.PasswordHash, r.grant.TOTPSecret = passwordHash, totpSecret
	if least := s.now().Add(deviceCollectTTL); r.expires.Before(least) {
		r.expires = least
	}
	return nil
}

// Cancel ends the approver's request unless its session was already written or is being written.
func (s *DeviceRequestStore) Cancel(id string, sessionID int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.owned(id, sessionID)
	switch {
	case r == nil || r.status == deviceCollecting || r.status == DeviceDone:
	case r.status == DeviceWaiting:
		s.drop(r)
	default:
		r.status = DeviceRefused
	}
}

// Poll answers the new device. On an approved request exactly one caller gets the Grant; the others
// see DeviceWaiting until that one is done.
func (s *DeviceRequestStore) Poll(secret string) (DevicePoll, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.live(s.bySecret[HashToken(secret)])
	if r == nil {
		return DevicePoll{}, ErrDeviceRequestGone
	}
	switch r.status {
	case DeviceConfirm:
		return DevicePoll{Status: DeviceConfirm, Number: r.number, Username: r.grant.Approver.Username}, nil
	case DeviceApproved, DeviceDone:
		if r.collects >= maxDeviceCollects {
			return DevicePoll{}, ErrDeviceRequestGone
		}
		r.collects++
		r.status = deviceCollecting
		grant := r.grant
		return DevicePoll{Status: DeviceApproved, Grant: &grant}, nil
	case deviceCollecting:
		return DevicePoll{Status: DeviceWaiting}, nil
	default:
		return DevicePoll{Status: r.status}, nil
	}
}

// Finish records the session a Grant became. The request stays until it expires, so a new device that
// lost the reply can collect again.
func (s *DeviceRequestStore) Finish(secret string, sessionID int64) {
	s.settle(secret, func(r *deviceRequest) {
		r.status = DeviceDone
		r.grant.SessionID = sessionID
	})
}

// Retry hands a Grant back after a failure that says nothing about the approval.
func (s *DeviceRequestStore) Retry(secret string) {
	s.settle(secret, func(r *deviceRequest) {
		r.collects--
		r.status = DeviceApproved
	})
}

// Refuse ends a request whose Grant no longer holds.
func (s *DeviceRequestStore) Refuse(secret string) {
	s.settle(secret, func(r *deviceRequest) { r.status = DeviceRefused })
}

func (s *DeviceRequestStore) settle(secret string, apply func(*deviceRequest)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.bySecret[HashToken(secret)]; r != nil && r.status == deviceCollecting {
		apply(r)
	}
}

func (s *DeviceRequestStore) join(r *deviceRequest, number string) {
	delete(s.byCode, r.codeHash)
	r.number = number
	r.status = DeviceConfirm
	r.expires = s.now().Add(deviceConfirmTTL)
}

func (s *DeviceRequestStore) view(r *deviceRequest) DeviceRequestView {
	status := r.status
	if status == deviceCollecting {
		status = DeviceApproved
	}
	return DeviceRequestView{
		ID: r.id, Status: status, NewDevice: r.grant.NewDevice, Approver: r.grant.Approver,
		ExpiresIn: r.expires.Sub(s.now()),
	}
}

func (s *DeviceRequestStore) owned(id string, sessionID int64) *deviceRequest {
	r := s.live(s.byID[id])
	if r == nil || r.grant.Approver.SessionID != sessionID {
		return nil
	}
	return r
}

func (s *DeviceRequestStore) live(r *deviceRequest) *deviceRequest {
	if r == nil || s.now().Before(r.expires) {
		return r
	}
	return nil
}

func (s *DeviceRequestStore) add(r *deviceRequest) {
	s.byID[r.id] = r
	s.byCode[r.codeHash] = r
	if r.secretHash != "" {
		s.bySecret[r.secretHash] = r
	}
}

func (s *DeviceRequestStore) drop(r *deviceRequest) {
	delete(s.byID, r.id)
	delete(s.byCode, r.codeHash)
	delete(s.bySecret, r.secretHash)
}

func (s *DeviceRequestStore) sweep(now time.Time) {
	for _, r := range s.byID {
		if !now.Before(r.expires) {
			s.drop(r)
		}
	}
}

func (s *DeviceRequestStore) count(match func(*deviceRequest) bool) int {
	n := 0
	for _, r := range s.byID {
		if match(r) {
			n++
		}
	}
	return n
}

func (s *DeviceRequestStore) dropOldest(match func(*deviceRequest) bool) bool {
	var oldest *deviceRequest
	for _, r := range s.byID {
		if match(r) && (oldest == nil || r.opened.Before(oldest.opened)) {
			oldest = r
		}
	}
	if oldest == nil {
		return false
	}
	s.drop(oldest)
	return true
}

func newDeviceKeys() (id, code string, err error) {
	if id, err = GenerateToken(); err != nil {
		return "", "", fmt.Errorf("device request id: %w", err)
	}
	if code, err = GenerateToken(); err != nil {
		return "", "", fmt.Errorf("device request code: %w", err)
	}
	return id, code, nil
}

// newDeviceNumber is 10 to 99, so it always reads as two digits.
func newDeviceNumber() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(90))
	if err != nil {
		return "", fmt.Errorf("device request number: %w", err)
	}
	return strconv.FormatInt(n.Int64()+10, 10), nil
}
