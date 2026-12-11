package service

import (
	"context"
	"time"

	"github.com/J3vb/OwnCord/Server/clientip"
)

// authBusyError is ErrAuthBusy from a site that queued for its admission slot, plus the
// budget's estimate of when a retry will be admitted (sent as Retry-After).
type authBusyError struct{ retryAfter time.Duration }

func (e *authBusyError) Error() string { return ErrAuthBusy.Error() }
func (e *authBusyError) Is(target error) bool {
	return target == ErrAuthBusy || target == ErrRateLimited
}
func (e *authBusyError) RetryAfter() time.Duration { return e.retryAfter }

// acquireAdmission queues for an admission slot. key names who is asking, so a
// refused caller's retry keeps its place in line; empty queues as a newcomer.
func (s *AuthService) acquireAdmission(ctx context.Context, key string, wait time.Duration) (release func(), err error) {
	release, retryAfter, ok := s.limiter.Admission().Acquire(ctx, wait, key)
	if !ok {
		return release, &authBusyError{retryAfter}
	}
	return release, nil
}

// admissionKey is who a login or registration is for the queue's fairness: the
// address and the canonical username, so a retry from the same place for the
// same account keeps the place in line its first attempt took.
func admissionKey(kind, ip, canonicalUsername string) string {
	return kind + ":" + clientip.RateKey(ip) + "\x00" + canonicalUsername
}
