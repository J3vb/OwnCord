package main

import (
	"strings"
	"testing"
)

func validSchema() schema {
	return schema{
		ProtocolEpoch:  1,
		ClientToServer: []message{{Wire: "ping", Go: "TypePing", TS: "Ping", Deadline: "bound"}},
		ServerToClient: []message{{Wire: "pong", Go: "TypePong", TS: "Pong", Content: boolPtr(false)}},
		Enums: []enum{{
			Name: "state", Go: "State", TS: "State",
			Values: []message{{Wire: "ready", Go: "StateReady", TS: "Ready"}},
		}},
		ErrorCodes: errorCodes{
			WS:   []message{{Wire: "INVALID_INPUT", Go: "ErrInvalidInput", TS: "INVALID_INPUT"}},
			REST: []message{{Wire: "INVALID_INPUT", Go: "InvalidInput", TS: "INVALID_INPUT"}},
		},
	}
}

func boolPtr(b bool) *bool { return &b }

type validateCase struct {
	name   string
	change func(*schema)
	want   string // a substring of the error, or "" when the schema is valid
}

func runValidateCases(t *testing.T, tests []validateCase) {
	t.Helper()
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := validSchema()
			tt.change(&s)
			err := validate(s)
			if tt.want == "" {
				if err != nil {
					t.Fatalf("valid schema rejected: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("validate() = %v, want %q", err, tt.want)
			}
		})
	}
}

func TestValidateGoIdentifierNamespaces(t *testing.T) {
	tests := []validateCase{
		{"distinct names", func(*schema) {}, ""},
		{"message directions share Go names", func(s *schema) {
			s.ServerToClient[0].Go = "TypePing"
		}, `duplicate Go constant "TypePing"`},
		{"enum type shares message names", func(s *schema) {
			s.Enums[0].Go = "TypePing"
		}, `duplicate Go identifier "TypePing"`},
		{"enum value shares message names", func(s *schema) {
			s.Enums[0].Values[0].Go = "TypePong"
		}, `duplicate Go identifier "TypePong"`},
		{"websocket error shares enum names", func(s *schema) {
			s.ErrorCodes.WS[0].Go = "StateReady"
		}, `duplicate Go identifier "StateReady"`},
		{"rest errors have a separate Go namespace", func(s *schema) {
			s.ErrorCodes.REST[0].Go = "ErrInvalidInput"
		}, ""},
		{"message directions have separate TS namespaces", func(s *schema) {
			s.ServerToClient[0].TS = "Ping"
		}, ""},
	}
	runValidateCases(t, tests)
}

func TestValidateErrorCodeKeysMatchWireValues(t *testing.T) {
	for _, list := range []string{"ws", "rest"} {
		t.Run(list, func(t *testing.T) {
			s := validSchema()
			if err := validate(s); err != nil {
				t.Fatalf("matching error code rejected: %v", err)
			}
			codes := s.ErrorCodes.WS
			if list == "rest" {
				codes = s.ErrorCodes.REST
			}
			codes[0].TS = "OTHER_CODE"
			want := `error_codes.` + list + ` "INVALID_INPUT": ts must equal wire, got "OTHER_CODE"`
			if err := validate(s); err == nil || err.Error() != want {
				t.Fatalf("validate() = %v, want %q", err, want)
			}
			codes[0].TS = codes[0].Wire
			if err := validate(s); err != nil {
				t.Fatalf("corrected error code rejected: %v", err)
			}
		})
	}
}

func TestValidateCommandFacts(t *testing.T) {
	tests := []validateCase{
		{"bound", func(*schema) {}, ""},
		{"handshake", func(s *schema) { s.ClientToServer[0].Deadline = "handshake" }, ""},
		{"exempt with a reason", func(s *schema) {
			s.ClientToServer[0].Deadline, s.ClientToServer[0].DeadlineReason = "exempt", "pairs a write with a call"
		}, ""},
		{"capability", func(s *schema) { s.ClientToServer[0].Capability = "game_activity" }, ""},
		{"missing deadline", func(s *schema) { s.ClientToServer[0].Deadline = "" }, "deadline must be"},
		{"unknown deadline", func(s *schema) { s.ClientToServer[0].Deadline = "optional" }, "deadline must be"},
		{"exempt without a reason", func(s *schema) { s.ClientToServer[0].Deadline = "exempt" }, "needs a deadline_reason"},
		{"reason on a bound command", func(s *schema) { s.ClientToServer[0].DeadlineReason = "why" }, "only for an exempt"},
		{"capability not a key", func(s *schema) { s.ClientToServer[0].Capability = "Game Activity" }, "lowercase ready capability key"},
		{"command fact on a server frame", func(s *schema) { s.ServerToClient[0].Deadline = "bound" }, "client_to_server only"},
		{"frame fact on a command", func(s *schema) { s.ClientToServer[0].Content = boolPtr(false) }, "server_to_client only"},
		{"message_family on a command", func(s *schema) { s.ClientToServer[0].MessageFamily = true }, "server_to_client only"},
		{"fact on an enum value", func(s *schema) { s.Enums[0].Values[0].Capability = "x" }, "client_to_server and server_to_client entries only"},
		{"fact on an error code", func(s *schema) { s.ErrorCodes.WS[0].Deadline = "bound" }, "entries only"},
	}
	runValidateCases(t, tests)
}

func TestValidateFrameFacts(t *testing.T) {
	tests := []validateCase{
		{"metadata", func(*schema) {}, ""},
		{"metadata with a reason", func(s *schema) { s.ServerToClient[0].ContentReason = "ids only" }, ""},
		{"content with a reason", func(s *schema) {
			s.ServerToClient[0].Content, s.ServerToClient[0].ContentReason = boolPtr(true), "a message body"
		}, ""},
		{"message family", func(s *schema) { s.ServerToClient[0].MessageFamily = true }, ""},
		{"missing content", func(s *schema) { s.ServerToClient[0].Content = nil }, "content is required"},
		{"content without a reason", func(s *schema) { s.ServerToClient[0].Content = boolPtr(true) }, "needs a content_reason"},
		{"content with a blank reason", func(s *schema) {
			s.ServerToClient[0].Content, s.ServerToClient[0].ContentReason = boolPtr(true), "  "
		}, "needs a content_reason"},
		{"frame fact on an enum value", func(s *schema) { s.Enums[0].Values[0].MessageFamily = true }, "entries only"},
		{"frame fact on an error code", func(s *schema) { s.ErrorCodes.WS[0].Content = boolPtr(true) }, "entries only"},
	}
	runValidateCases(t, tests)
}

func TestRenderGoEmitsCommandFacts(t *testing.T) {
	s := validSchema()
	s.ClientToServer = append(s.ClientToServer, message{
		Wire: "mod", Go: "TypeMod", TS: "Mod", Deadline: "exempt", DeadlineReason: "pairs a write", Capability: "threads",
	})
	src, err := renderGo(s)
	if err != nil {
		t.Fatalf("renderGo: %v", err)
	}
	// gofmt aligns the values, so compare with the padding squeezed out.
	got := strings.Join(strings.Fields(string(src)), " ")
	for _, want := range []string{
		"TypePing: {Deadline: CommandDeadlineBound}",
		`TypeMod: {Deadline: CommandDeadlineExempt, DeadlineReason: "pairs a write", Capability: "threads"}`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("generated Go lacks %q", want)
		}
	}
}

func TestRenderGoEmitsFrameFacts(t *testing.T) {
	s := validSchema()
	s.ServerToClient = append(s.ServerToClient,
		message{Wire: "msg", Go: "TypeMsg", TS: "Msg", Content: boolPtr(true), ContentReason: "a body", MessageFamily: true},
		message{Wire: "del", Go: "TypeDel", TS: "Del", Content: boolPtr(false), MessageFamily: true})
	src, err := renderGo(s)
	if err != nil {
		t.Fatalf("renderGo: %v", err)
	}
	got := strings.Join(strings.Fields(string(src)), " ")
	for _, want := range []string{
		"TypePong: {Content: false}",
		`TypeMsg: {Content: true, ContentReason: "a body", MessageFamily: true}`,
		"TypeDel: {Content: false, MessageFamily: true}",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("generated Go lacks %q", want)
		}
	}
}

// The schema decoder rejects a key the generator does not know, so a typo in a
// fact name fails generation instead of being dropped.
func TestDecodeRejectsUnknownFactKey(t *testing.T) {
	if _, err := decodeSchema(strings.NewReader(`{"client_to_server":[{"wire":"x","deadlin":"bound"}]}`)); err == nil {
		t.Fatal("unknown key decoded without error")
	}
	if _, err := decodeSchema(strings.NewReader(`{"client_to_server":[{"wire":"x","deadline":"bound"}]}`)); err != nil {
		t.Fatalf("known key refused: %v", err)
	}
}
