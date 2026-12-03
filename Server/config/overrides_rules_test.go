package config_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

// ruleCases lists, per panel key, values its rule accepts and values it refuses.
var ruleCases = []struct {
	key    string
	accept []any
	reject []any
}{
	{
		key:    "voice.livekit_url",
		accept: []any{"ws://localhost:7880", "wss://lk.example.com", "ws://192.0.2.1:7880", "wss://[2001:db8::1]:7880/rtc"},
		reject: []any{"http://lk.example.com", "https://lk.example.com:7880", "", "ws://", "wss:///rtc", "lk.example.com:7880", "ws://lk.example.com\n", float64(7880)},
	},
	{
		key:    "voice.livekit_version",
		accept: []any{"", "1.13.11", "0.0.1"},
		reject: []any{"v1.13.11", "1.13", "1.13.11-rc1", " 1.13.11", "1.13.11/../../bin", "../1.13.11", "1.13.11/livekit-server", true},
	},
	{
		key:    "voice.node_ip",
		accept: []any{"", "203.0.113.7", "2001:db8::1"},
		reject: []any{"voice.example.com", "localhost", "203.0.113.0/24", "2001:db8::/32", "203.0.113.7:7881", float64(1)},
	},
	{
		key:    "telemetry.otlp_endpoint",
		accept: []any{"", "collector:4317", "10.0.0.5:4317", "[2001:db8::1]:4317"},
		reject: []any{"collector", "10.0.0.5", "2001:db8::1", "http://collector:4317", "collector:4317\r\n"},
	},
	{
		key:    "telemetry.service_name",
		accept: []any{"o", "owncord", strings.Repeat("s", 100), strings.Repeat("é", 50)},
		reject: []any{"", strings.Repeat("s", 101), strings.Repeat("é", 51), "own\tcord", "own\ncord", float64(1)},
	},
	{
		// tls.domain runs config.ValidateHostname: everything it refuses is
		// refused here too, and an empty value clears the domain.
		key:    "tls.domain",
		accept: []any{"", "chat.example.com", "xn--bcher-kva.example"},
		reject: []any{"*.example.com", "chat..example.com", "chat.example.com.", "chat_1.example.com", "::1", strings.Repeat("a", 64) + ".example", strings.Repeat("a.", 126) + "ab"},
	},
}

func TestValidateOverrides_PerKeyRules(t *testing.T) {
	t.Parallel()
	for _, tc := range ruleCases {
		for _, v := range tc.accept {
			if err := config.ValidateOverrides(map[string]any{tc.key: v}); err != nil {
				t.Errorf("%s=%#v: %v, want accepted", tc.key, v, err)
			}
		}
		for _, v := range tc.reject {
			err := config.ValidateOverrides(map[string]any{tc.key: v})
			if !errors.Is(err, config.ErrInvalidValue) {
				t.Errorf("%s=%#v: error = %v, want ErrInvalidValue", tc.key, v, err)
				continue
			}
			if !strings.Contains(err.Error(), tc.key) {
				t.Errorf("%s=%#v: error %q does not name the key", tc.key, v, err)
			}
		}
	}
}

// An accepted value survives the round trip through the file: ReadOverrides
// validates it again and returns it unchanged.
func TestSaveOverrides_AcceptedRuleValuesReadBack(t *testing.T) {
	t.Parallel()
	for _, tc := range ruleCases {
		for _, v := range tc.accept {
			path := config.OverridesPath(t.TempDir())
			mustDo(t, "SaveOverrides "+tc.key, config.SaveOverrides(path, map[string]any{tc.key: v}))
			got, err := config.ReadOverrides(path)
			mustDo(t, "ReadOverrides "+tc.key, err)
			if got[tc.key] != v {
				t.Errorf("%s: read back %#v, want %#v", tc.key, got[tc.key], v)
			}
		}
	}
}

// A nil value is a removal, so it skips the key's value rule; the dry run and
// the save both take it, and the save drops only that key.
func TestOverrides_NilRemovesWithoutRunningTheRule(t *testing.T) {
	t.Parallel()
	path := config.OverridesPath(t.TempDir())
	mustDo(t, "seed", config.SaveOverrides(path, map[string]any{
		"voice.livekit_url": "wss://lk.example.com", "voice.node_ip": "203.0.113.7",
	}))
	mustDo(t, "ValidateOverrides(nil)", config.ValidateOverrides(map[string]any{"voice.livekit_url": nil}))
	mustDo(t, "SaveOverrides(nil)", config.SaveOverrides(path, map[string]any{"voice.livekit_url": nil}))
	got, err := config.ReadOverrides(path)
	mustDo(t, "ReadOverrides", err)
	if _, ok := got["voice.livekit_url"]; ok {
		t.Errorf("voice.livekit_url still present after a nil save: %v", got)
	}
	if got["voice.node_ip"] != "203.0.113.7" {
		t.Errorf("voice.node_ip = %#v, want it kept", got["voice.node_ip"])
	}
}

// The dry run refuses a key the panel may not set with the same sentinel as
// the save, even when another key in the batch is valid or the value is nil.
func TestValidateOverrides_NonEditableKeyWrapsErrNotEditable(t *testing.T) {
	t.Parallel()
	for _, changes := range []map[string]any{
		{"server.data_dir": "/elsewhere"},
		{"server.data_dir": nil},
		{"server.data_dir": "/elsewhere", "voice.node_ip": "203.0.113.7"},
	} {
		err := config.ValidateOverrides(changes)
		if !errors.Is(err, config.ErrNotEditable) {
			t.Errorf("ValidateOverrides(%v) = %v, want ErrNotEditable", changes, err)
			continue
		}
		if errors.Is(err, config.ErrInvalidValue) || !strings.Contains(err.Error(), "server.data_dir") {
			t.Errorf("ValidateOverrides(%v) = %q, want a not-editable error naming server.data_dir", changes, err)
		}
	}
}
