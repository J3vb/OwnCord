package main

import (
	"context"
	"time"
)

// timer is one periodic or one-shot client timer of a socket.
type timer struct {
	next   int64 // unix ms
	period int64 // 0 = one-shot
	fire   func()
}

// phased is the first fire of a periodic timer that keeps the phase the
// user's first connection gave it. The first connection starts it from now,
// as setInterval would; a later one re-anchors on that phase, so a herd
// that reopens every socket at once does not line everybody's sends up.
func (u *user) phased(name string, periodMS, now int64) int64 {
	phase, ok := u.timerPhase[name]
	if !ok {
		u.timerPhase[name] = now % periodMS
		return now + periodMS
	}
	return now + ((phase-now)%periodMS+periodMS)%periodMS
}

func (s *session) timers(ctx context.Context) {
	u, r := s.u, s.u.r
	now := r.nowMS()
	var list []*timer
	if !u.herdDropped {
		// At its slot inside the herd spread the user drops its own socket
		// (deliberately, not an error), and the next dial is a full `ready`
		// with the token alone, as every client gets after a server restart.
		list = append(list, &timer{next: max(now+1, u.herdDropMS()), fire: func() {
			u.herdDropped = true
			r.m.add("herd_drops", r.phaseNow(), 1)
			s.close()
		}})
	}
	if u.active {
		// Two timers on their own phases, each silent in the other's window,
		// so the burst raises the rate without re-aligning anyone.
		send, burst := int64(r.p.sendMS), int64(r.p.burstSendMS)
		list = append(list,
			&timer{next: u.phased("send", send, now), period: send, fire: func() {
				if r.p.phaseAt(float64(r.nowMS()-r.startMS)/1000) != "burst" {
					s.chat(ctx)
				}
			}},
			&timer{next: u.phased("burst", burst, now), period: burst, fire: func() {
				if r.p.phaseAt(float64(r.nowMS()-r.startMS)/1000) == "burst" {
					s.chat(ctx)
				}
			}})
	}
	// Leave with a close frame a second before the ramp-down slot, rather
	// than have the deadline drop the connection. Presence only on a status
	// flip, once per 10 min, each user on its own slot of that period.
	list = append(list, &timer{next: max(now+1, u.leaveMS()-1000), fire: s.close}, &timer{next: u.phased("presence", presenceMS, now), period: presenceMS, fire: func() {
		if s.isAuthed() {
			if u.presence == "idle" {
				u.presence = "online"
			} else {
				u.presence = "idle"
			}
			s.send(ctx, "presence_update", map[string]any{"status": u.presence})
		}
	}})
	runTimers(ctx, list, r.nowMS)
}

// runTimers fires the earliest due timer until ctx ends or none is left.
func runTimers(ctx context.Context, list []*timer, now func() int64) {
	for len(list) > 0 {
		first := 0
		for i, t := range list {
			if t.next < list[first].next {
				first = i
			}
		}
		t := list[first]
		if !sleepCtx(ctx, time.Duration(t.next-now())*time.Millisecond) {
			return
		}
		t.fire()
		if t.period == 0 {
			list = append(list[:first], list[first+1:]...)
			continue
		}
		// A stalled tick is skipped rather than replayed, as setInterval does.
		t.next = max(t.next+t.period, now()+1)
	}
}
