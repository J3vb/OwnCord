package service

import (
	"context"
	"log/slog"
)

// A join alarm reaches each moderator's phone as one generic push. Like the attention push it names
// nothing: the phone says many people joined, and the app says how many and offers the lockdown.

var pushJoinAlarmPayload = []byte(`{"t":"join_alarm"}`)

// pushJoinAlarmHeaders: the alarm is about the next few minutes, so a phone that stays off for longer
// does not need it.
var pushJoinAlarmHeaders = pushDelivery{ttl: "900", urgency: "high"}

// joinAlarmPushMax bounds how many staff accounts one alarm is pushed to.
const joinAlarmPushMax = 200

// SendJoinAlarm delivers the join alarm push to every subscription of an account that can moderate,
// online or not. Never errors: a failed read or delivery sends nothing or counts a failure.
func (d *PushDispatcher) SendJoinAlarm(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, pushDispatchTimeout)
	defer cancel()
	audience, err := d.st.ListModeratorIDs(ctx, joinAlarmPushMax)
	if err != nil {
		slog.Error("PushDispatcher.SendJoinAlarm ListModeratorIDs", "err", err)
		return
	}
	if len(audience) == 0 {
		return
	}
	d.sendFixed(ctx, audience, pushJoinAlarmPayload, pushJoinAlarmHeaders, "SendJoinAlarm")
}
