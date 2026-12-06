package ws

import (
	"context"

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
		Reply:  buildSidebarPinOK(info.ReqID, c.ChannelID, c.Pinned),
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
