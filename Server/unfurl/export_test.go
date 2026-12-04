package unfurl

// RateLimited counts jobs refused because their author was over the per-minute link cap.
func (u *Unfurler) RateLimited() uint64 { return u.rateLimited.Load() }
