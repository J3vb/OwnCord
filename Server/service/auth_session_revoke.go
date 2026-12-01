package service

import (
	"context"
	"log/slog"
)

func keepSessionID(p Principal) int64 {
	if p.Session != nil {
		return p.Session.ID
	}
	return 0
}

// revokeOtherSessionsAfterAuthChange clears pending second-factor login challenges, then revokes
// every session but keepSessionID, after a committed 2FA change, as UserService.ChangePassword
// does. Challenges go first: a sign-in that completed its challenge before the purge has already
// stored its session, which the revocation below removes. Each step is retried once; failed is
// true only when the sessions could not be revoked, and revoked reports what succeeded, so the
// caller reports partial success. A challenge purge that fails twice is logged.
func (s *twoFactor) revokeOtherSessionsAfterAuthChange(ctx context.Context, userID, keepSessionID int64, action string) (revoked int64, failed bool) {
	if s.partial != nil {
		if err := s.partial.RevokeForUser(ctx, userID); err != nil {
			slog.Error("DeleteUserPartialAuthChallenges after "+action, "err", err, "user_id", userID)
			if retryErr := s.partial.RevokeForUser(ctx, userID); retryErr != nil {
				slog.Error("DeleteUserPartialAuthChallenges retry after "+action, "err", retryErr, "user_id", userID)
			}
		}
	}
	revoked, err := s.st.DeleteOtherSessions(ctx, userID, keepSessionID)
	if err != nil {
		slog.Error("DeleteOtherSessions after "+action, "err", err, "user_id", userID)
		revokedRetry, retryErr := s.st.DeleteOtherSessions(ctx, userID, keepSessionID)
		if retryErr != nil {
			slog.Error("DeleteOtherSessions retry after "+action, "err", retryErr, "user_id", userID)
			failed = true
		} else {
			revoked += revokedRetry
		}
	}
	if revoked > 0 {
		slog.Info("revoked other sessions after "+action, "user_id", userID, "revoked", revoked)
		if d, ok := s.broadcaster.(SessionDisconnector); ok {
			d.DisconnectIfSessionRevoked(userID)
		}
	}
	return revoked, failed
}
