package ws

import (
	"context"

	"github.com/J3vb/OwnCord/Server/service"
)

// joinAlarmPayload is the join_alarm payload: how many accounts joined within how many minutes, and whether
// the alarm switched an automatic lockdown on. It names no account.
type joinAlarmPayload struct {
	Count    int  `json:"count"`
	Minutes  int  `json:"minutes"`
	Lockdown bool `json:"lockdown"`
}

func buildJoinAlarm(ev service.JoinAlarmEvent) []byte {
	return buildJSON(wsMsg{Type: MsgTypeJoinAlarm, Payload: joinAlarmPayload{Count: ev.Count, Minutes: ev.Minutes, Lockdown: ev.Lockdown}})
}

// SendJoinAlarm tells every connected moderation-bit holder that many accounts joined at once. Targeted and
// unsequenced: a staff member who connects later is not told, as the alarm is about the next few minutes.
func (h *Hub) SendJoinAlarm(ctx context.Context, ev service.JoinAlarmEvent) {
	msg := buildJoinAlarm(ev)
	for _, uid := range h.moderationAudience(ctx) {
		h.SendToUser(uid, msg)
	}
}
