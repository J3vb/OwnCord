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
