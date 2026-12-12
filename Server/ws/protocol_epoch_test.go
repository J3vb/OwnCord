package ws_test

// protocol_epoch_test.go — the auth handshake's epoch check (B2-2).
//
// The server accepts an auth frame whose `epoch` lies in
// [minClientEpoch, ProtocolEpoch]; absent means 0. Since epoch 2 the window is
// the current epoch alone, so a 2.12.x client (epoch 1) and anything older is
// told to update. Anything outside the window gets one auth_error carrying code
// "protocol_epoch_unsupported" plus the numbers a client needs to say which
// side is out of date, and then the same 1008 close every other handshake
// failure gets. Reuses the contract-test rig so the table drives a real socket.

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/ws"
)

func TestAuth_ProtocolEpoch(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		epoch  any // nil = field absent
		accept bool
		older  bool // on reject: is the client the older side?
	}{
		{name: "absent", epoch: nil, accept: false, older: true},
		{name: "zero", epoch: 0, accept: false, older: true},
		{name: "previous", epoch: ws.ProtocolEpoch - 1, accept: false, older: true},
		{name: "current", epoch: ws.ProtocolEpoch, accept: true},
		{name: "newer", epoch: ws.ProtocolEpoch + 1, accept: false, older: false},
		{name: "negative", epoch: -1, accept: false, older: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			r := newEpochRig(t, "protocol-epoch-"+tc.name)
			_, tok := r.seedUser(t, "alice")
			c := r.dial(t, "alice")

			payload := map[string]any{"token": tok, "last_seq": 0}
			if tc.epoch != nil {
				payload["epoch"] = tc.epoch
			}
			c.send(map[string]any{"type": "auth", "payload": payload})

			if tc.accept {
				c.expect("auth_ok")
				return
			}

			frame := c.expect("auth_error")
			p, _ := frame["payload"].(map[string]any)
			if got := p["code"]; got != "protocol_epoch_unsupported" {
				t.Fatalf("code = %v, want protocol_epoch_unsupported: %v", got, p)
			}
			if got := p["server_epoch"]; got != json.Number(strconv.Itoa(ws.ProtocolEpoch)) {
				t.Fatalf("server_epoch = %v (%T), want %d", got, got, ws.ProtocolEpoch)
			}
			if got := p["min_epoch"]; got != json.Number(strconv.Itoa(ws.MinClientEpoch)) {
				t.Fatalf("min_epoch = %v, want %d", got, ws.MinClientEpoch)
			}
			msg, _ := p["message"].(string)
			want := "update the server"
			if tc.older {
				want = "update the client"
			}
			if !strings.Contains(msg, want) {
				t.Fatalf("message = %q, want it to say %q", msg, want)
			}
			c.expectClosed()
		})
	}
}
