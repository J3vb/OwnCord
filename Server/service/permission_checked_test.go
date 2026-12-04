package service

import "context"

// HasChannelPermChecked is HasChannelPerm that separates "the lookup failed" (err != nil, verdict
// meaningless) from "the user lacks the bit" (false, nil), so the tests can assert a lookup failure
// surfaces instead of reading as a denial.
func (s *PermissionService) HasChannelPermChecked(ctx context.Context, userID, channelID, perm int64) (bool, error) {
	cp, err := s.getOrPopulate(ctx, userID)
	if err != nil {
		return false, err
	}
	if cp == nil {
		return false, nil
	}
	key, err := s.overrideKey(ctx, channelID)
	if err != nil {
		return false, err
	}
	return s.checker.HasChannelPermBatch(cp.grants, key, perm), nil
}
