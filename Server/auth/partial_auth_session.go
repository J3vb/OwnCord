package auth

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// ErrPartialAuthChallengeGone is CompleteWithSession's answer for a challenge that is unknown,
// expired, already claimed or revoked: no session was stored.
var ErrPartialAuthChallengeGone = errors.New("partial-auth challenge is gone")

// ErrPartialAuthCredentialsChanged is IssueForCredentials' answer when the account no longer
// holds the password hash or second-factor secret the sign-in checked: no challenge was stored.
var ErrPartialAuthCredentialsChanged = errors.New("partial-auth credentials changed")

// PartialAuthCredentialIssuer is the optional slice of SecondFactorPersister that writes a new
// challenge only while the account still holds the password hash and second-factor secret the
// sign-in checked. inserted is false, and nothing is written, when they no longer match.
type PartialAuthCredentialIssuer interface {
	InsertPartialAuthForCredentials(ctx context.Context, tokenHash string, userID int64, device, ip string, expiresAt time.Time, passwordHash string, totpSecret *string) (inserted bool, err error)
}

// IssueForCredentials is Issue for a sign-in that checked passwordHash and totpSecret. With a
// persister that implements PartialAuthCredentialIssuer the challenge is written in the same
// statement that checks the account still holds both, and ErrPartialAuthCredentialsChanged is
// the answer when it does not. The memory-only store, which cannot read the account, issues as
// Issue does.
func (s *PartialAuthStore) IssueForCredentials(ctx context.Context, userID int64, device, ip, passwordHash string, totpSecret *string) (string, error) {
	issuer, ok := s.persist.(PartialAuthCredentialIssuer)
	if !ok {
		return s.Issue(ctx, userID, device, ip)
	}
	token, err := generateOpaqueToken()
	if err != nil {
		return "", fmt.Errorf("generating partial-auth token: %w", err)
	}
	inserted, err := issuer.InsertPartialAuthForCredentials(ctx, HashToken(token), userID, device, ip, time.Now().Add(s.ttl), passwordHash, totpSecret)
	if err != nil {
		return "", fmt.Errorf("persisting partial-auth challenge: %w", err)
	}
	if !inserted {
		return "", ErrPartialAuthCredentialsChanged
	}
	return token, nil
}

// PartialAuthSessionClaimer is the optional slice of SecondFactorPersister that claims a live
// challenge and inserts the session it completes in one transaction. found is false, and nothing
// is written, for a challenge that is gone or expired; on an error nothing is written either.
type PartialAuthSessionClaimer interface {
	ClaimPartialAuthSession(ctx context.Context, challengeHash, sessionHash string, now time.Time) (userID int64, device, ip string, found bool, err error)
}

// CompleteWithSession claims the challenge under token and stores the session that completes it
// as one step: either the challenge is spent and the session exists, or neither changed. A
// RevokeForUser therefore orders wholly before it (the claim finds nothing) or after it (the
// session exists for the revocation that follows the purge), and a failed store never puts a
// challenge back behind a purge. create stores the session for the memory-only store; with a
// persister that implements PartialAuthSessionClaimer the persister stores it under sessionHash.
func (s *PartialAuthStore) CompleteWithSession(ctx context.Context, token, sessionHash string, create func(ctx context.Context, c PartialAuthChallenge) error) (PartialAuthChallenge, error) {
	if s.persist != nil {
		return s.completePersisted(ctx, token, sessionHash, create)
	}

	// Memory-only: hold the store lock across create, so RevokeForUser waits for the pair.
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cleanupExpiredLocked()
	entry, ok := s.entries[token]
	if !ok {
		return PartialAuthChallenge{}, ErrPartialAuthChallengeGone
	}
	if err := create(ctx, entry); err != nil {
		return PartialAuthChallenge{}, fmt.Errorf("storing the completed sign-in: %w", err)
	}
	delete(s.entries, token)
	return entry, nil
}

func (s *PartialAuthStore) completePersisted(ctx context.Context, token, sessionHash string, create func(ctx context.Context, c PartialAuthChallenge) error) (PartialAuthChallenge, error) {
	if claimer, ok := s.persist.(PartialAuthSessionClaimer); ok {
		userID, device, ip, found, err := claimer.ClaimPartialAuthSession(ctx, HashToken(token), sessionHash, time.Now())
		if err != nil {
			return PartialAuthChallenge{}, fmt.Errorf("claiming partial-auth challenge: %w", err)
		}
		if !found {
			return PartialAuthChallenge{}, ErrPartialAuthChallengeGone
		}
		return PartialAuthChallenge{UserID: userID, Device: device, IP: ip}, nil
	}
	// A persister without the one-transaction claim: claim, store, and put the claim back on a
	// failed store.
	entry, ok := s.Consume(ctx, token)
	if !ok {
		return PartialAuthChallenge{}, ErrPartialAuthChallengeGone
	}
	if err := create(ctx, entry); err != nil {
		s.Restore(ctx, token, entry)
		return PartialAuthChallenge{}, fmt.Errorf("storing the completed sign-in: %w", err)
	}
	return entry, nil
}
