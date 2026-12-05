package app

import (
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

// TestPushDispatchGate_FollowsEnabledOnly pins that push.enabled alone gates
// the dispatcher startHub builds.
func TestPushDispatchGate_FollowsEnabledOnly(t *testing.T) {
	cases := []struct {
		name    string
		enabled bool
		want    bool
	}{
		{"off (compiled default)", false, false},
		{"on", true, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg := &config.Config{Push: config.PushConfig{Enabled: c.enabled}}
			if got := pushDispatchEnabled(cfg); got != c.want {
				t.Errorf("Enabled=%v: pushDispatchEnabled = %v, want %v", c.enabled, got, c.want)
			}
		})
	}
}
