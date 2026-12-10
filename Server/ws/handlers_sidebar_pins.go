package ws

import (
	"context"
	"log/slog"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/service"
)

// SidebarPinDeps holds dependencies for the sidebar pin handler.
type SidebarPinDeps struct {
	Limiter *auth.RateLimiter
	Pins    *service.SidebarPinService
}

// registerSidebarPinHandlers registers sidebar_pin. A hub without Services has no pin service: the command
// answers INTERNAL (sidebarPinsUnavailable) and ready does not advertise `sidebar_pins`.
func registerSidebarPinHandlers(r *HandlerRegistry, deps SidebarPinDeps) {
	r.RegisterV2(MsgTypeSidebarPin, handleSidebarPinV2, deps)
}

func sidebarPinsUnavailable() Result {
	return Result{Error: ClientError{Code: ErrCodeInternal, Message: "sidebar pins are unavailable"}}
}

// handleSidebarPinV2 replies sidebar_pin_ok and sends the whole list as sidebar_pins_update to every socket of
// the sender, which is how a second device learns of the change. A repeat replies and sends the unchanged list.
func handleSidebarPinV2(ctx context.Context, cmd Command, info ClientInfo, deps any) Result {
	d := deps.(SidebarPinDeps)
	if d.Pins == nil {
		return sidebarPinsUnavailable()
	}
	c := cmd.(SidebarPinCmd)
	// Own budget (the focus one): pinning is user-paced.
	if d.Limiter != nil && !d.Limiter.Allow(auth.Key("sidebarpin", info.UserID), focusRateLimit, focusRateWindow) {
		return Result{Error: ClientError{Code: ErrCodeRateLimited, Message: "too many sidebar pin changes"}}
	}
	ids, rev, err := d.Pins.SetPin(ctx, info.UserID, c.ChannelID, c.Pinned)
	if err != nil {
		return serviceErrorToResult(err)
	}
	return Result{
		Reply:  buildSidebarPinOK(info.ReqID, c.ChannelID, c.Pinned, ids, rev),
		Events: []Event{sidebarPinsEvt{targetUserID: info.UserID, payload: buildSidebarPinsUpdate(ids, rev)}},
	}
}

func (h *Hub) wireSidebarPins(reg *HandlerRegistry, svc *service.Services) {
	deps := SidebarPinDeps{Limiter: h.limiter}
	if svc != nil {
		deps.Pins = svc.SidebarPins
		h.sidebarPins = svc.SidebarPins
	}
	registerSidebarPinHandlers(reg, deps)
}

// sidebarPinsResumeFrame is the sidebar_pins_update a resumed client gets, or nil when the server has no pin
// service, the user never pinned anything, or the read fails (the client then keeps what it had until the next
// ready).
func (h *Hub) sidebarPinsResumeFrame(ctx context.Context, userID int64) []byte {
	if h.sidebarPins == nil {
		return nil
	}
	ids, rev, err := h.sidebarPins.ListPins(ctx, userID, nil)
	if err != nil {
		slog.Warn("ws: resume sidebar pins read failed, skipping", "user_id", userID, "err", err)
		return nil
	}
	if rev == 0 && len(ids) == 0 {
		// Never pinned: the client's empty list at rev 0 is already right.
		return nil
	}
	return buildSidebarPinsUpdate(ids, rev)
}

// ResendSidebarPinsIfPinned sends userID's sockets their current pin list when any of channelIDs is among
// their stored pins. A list goes out filtered to what the user can read, and nothing announces a change in
// that, so a pin on a channel that comes back into view (or leaves it) would otherwise stay wrong until the
// next ready. Each resend raises the rev before it reads, so of two resends close together the later list
// carries the higher rev and wins on the client whichever frame is queued last.
func (h *Hub) ResendSidebarPinsIfPinned(ctx context.Context, userID int64, channelIDs ...int64) {
	if h.sidebarPins == nil || len(channelIDs) == 0 || !h.isConnected(userID) {
		return
	}
	pinned, err := h.sidebarPins.PinsAny(ctx, userID, channelIDs)
	if err != nil {
		slog.Warn("ws: sidebar pins check after a visibility change failed", "user_id", userID, "err", err)
		return
	}
	if !pinned {
		return
	}
	h.sendRefreshedSidebarPins(ctx, userID)
}

// sendRefreshedSidebarPins raises userID's pin rev, then sends their sockets the list filtered by what they
// can read now. A failed read sends nothing: the client keeps its list until the next resend or ready.
func (h *Hub) sendRefreshedSidebarPins(ctx context.Context, userID int64) {
	ids, rev, err := h.sidebarPins.RefreshPins(ctx, userID)
	if err != nil {
		slog.Warn("ws: sidebar pins resend after a visibility change failed", "user_id", userID, "err", err)
		return
	}
	h.SendToUserHigh(userID, buildSidebarPinsUpdate(ids, rev))
}
