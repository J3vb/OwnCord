package app

import (
	"context"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/J3vb/OwnCord/Server/service"
)

// wireJoinAlarm delivers a raised join alarm to the staff online (a join_alarm frame) and, with push on,
// to every staff phone. The push runs on the background group, created by startBackgroundJobs and read
// only when an alarm is raised.
func (a *App) wireJoinAlarm(rt api.Runtime) {
	if rt.Services == nil || rt.Services.JoinAlarm == nil || a.hub == nil {
		return
	}
	hub := a.hub
	dispatcher := rt.Services.PushDispatch
	rt.Services.JoinAlarm.SetNotifier(func(ctx context.Context, ev service.JoinAlarmEvent) {
		hub.SendJoinAlarm(ctx, ev)
		if dispatcher != nil {
			a.background.Go(ctx, dispatcher.SendJoinAlarm)
		}
	})
}
