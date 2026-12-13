package main

// Facts the schema declares per message: what client_to_server entries say about
// their command and server_to_client entries about their frame. Validation and
// the generated tables live here; main.go carries the schema model and rendering.

import (
	"fmt"
	"strings"
)

// Values of a command's deadline fact.
const (
	deadlineBound     = "bound"     // its handler runs under the per-frame deadline
	deadlineExempt    = "exempt"    // its handler runs on the connection context; deadline_reason says why
	deadlineHandshake = "handshake" // read by the auth handshake, never dispatched through the handler registry
)

// goDeadline maps a deadline fact to the generated Go constant that carries it.
var goDeadline = map[string]string{
	deadlineBound:     "CommandDeadlineBound",
	deadlineExempt:    "CommandDeadlineExempt",
	deadlineHandshake: "CommandDeadlineHandshake",
}

func (m *message) hasCommandFacts() bool {
	return m.Deadline != "" || m.DeadlineReason != "" || m.Capability != ""
}

// validateCommandFacts checks the facts one client_to_server entry declares:
// a known deadline, a reason exactly when it is exempt, and a capability that
// is a bare lowercase key (the ws tests check it names a ready capability).
func validateCommandFacts(m *message) error {
	if _, ok := goDeadline[m.Deadline]; !ok {
		return fmt.Errorf("client_to_server %q: deadline must be %q, %q or %q, got %q",
			m.Wire, deadlineBound, deadlineExempt, deadlineHandshake, m.Deadline)
	}
	if m.Deadline == deadlineExempt && strings.TrimSpace(m.DeadlineReason) == "" {
		return fmt.Errorf("client_to_server %q: an exempt deadline needs a deadline_reason", m.Wire)
	}
	if m.Deadline != deadlineExempt && m.DeadlineReason != "" {
		return fmt.Errorf("client_to_server %q: deadline_reason is only for an exempt deadline", m.Wire)
	}
	for _, r := range m.Capability {
		if (r < 'a' || r > 'z') && r != '_' {
			return fmt.Errorf("client_to_server %q: capability %q must be a lowercase ready capability key", m.Wire, m.Capability)
		}
	}
	return nil
}

func (m *message) hasFrameFacts() bool {
	return m.Content != nil || m.ContentReason != "" || m.MessageFamily
}

// validateFrameFacts checks the facts one server_to_client entry declares: a
// content classification, and a reason whenever the frame is content (the
// reason is what a reviewer weighs the NSFW gate against). A metadata frame
// may carry a reason too, saying why it is metadata.
func validateFrameFacts(m *message) error {
	if m.Content == nil {
		return fmt.Errorf("server_to_client %q: content is required (true for NSFW-gated content, false for metadata)", m.Wire)
	}
	if *m.Content && strings.TrimSpace(m.ContentReason) == "" {
		return fmt.Errorf("server_to_client %q: a content frame needs a content_reason", m.Wire)
	}
	return nil
}

// writeCommandFacts emits the table of facts each client_to_server entry
// declares. Production reads it for the deadline dispatch, tests for the
// handler registry and the ready capabilities.
func writeCommandFacts(b *strings.Builder, cmds []message) {
	b.WriteString(`
// CommandDeadline says how a command's handler is bounded in time.
type CommandDeadline string

const (
	// CommandDeadlineBound: the handler runs under the per-frame deadline.
	CommandDeadlineBound CommandDeadline = "bound"
	// CommandDeadlineExempt: the handler runs on the connection context; the
	// fact's DeadlineReason says why.
	CommandDeadlineExempt CommandDeadline = "exempt"
	// CommandDeadlineHandshake: the auth handshake reads the frame; it never
	// reaches the handler registry.
	CommandDeadlineHandshake CommandDeadline = "handshake"
)

// CommandFact is what protocol/schema.json declares about one client -> server command.
type CommandFact struct {
	Deadline       CommandDeadline
	DeadlineReason string // set exactly when Deadline is exempt
	// Capability is the ready.capabilities key that gates the command, or empty
	// when every server supports it.
	Capability string
}

// CommandFacts holds the declared facts of every client -> server message type, keyed by wire name.
// It is built once and never written.
var CommandFacts = map[string]CommandFact{
`)
	for i := range cmds {
		m := &cmds[i]
		fmt.Fprintf(b, "\t%s: {Deadline: %s", m.Go, goDeadline[m.Deadline])
		if m.DeadlineReason != "" {
			fmt.Fprintf(b, ", DeadlineReason: %q", m.DeadlineReason)
		}
		if m.Capability != "" {
			fmt.Fprintf(b, ", Capability: %q", m.Capability)
		}
		b.WriteString("},\n")
	}
	b.WriteString("}\n")
}

// writeFrameFacts emits the table of facts each server_to_client entry
// declares. Production reads it for the NSFW content gate and the tombstone
// sweep; tests check the other tables that name frames against it.
func writeFrameFacts(b *strings.Builder, frames []message) {
	b.WriteString(`
// FrameFact is what protocol/schema.json declares about one server -> client frame.
type FrameFact struct {
	// Content is true for a frame that carries a message body or discloses one, which the
	// NSFW content gate narrows to readers who acknowledged the channel; false for metadata.
	Content bool
	// ContentReason is the schema's why for the classification: always set for a content
	// frame, set for a metadata frame when the reason is not obvious.
	ContentReason string
	// MessageFamily is true for a frame that carries or names a message's content, which a
	// retention purge removes and a tombstone drops.
	MessageFamily bool
}

// FrameFacts holds the declared facts of every server -> client message type, keyed by wire name.
// It is built once and never written.
var FrameFacts = map[string]FrameFact{
`)
	for i := range frames {
		m := &frames[i]
		fmt.Fprintf(b, "\t%s: {Content: %t", m.Go, *m.Content)
		if m.ContentReason != "" {
			fmt.Fprintf(b, ", ContentReason: %q", m.ContentReason)
		}
		if m.MessageFamily {
			b.WriteString(", MessageFamily: true")
		}
		b.WriteString("},\n")
	}
	b.WriteString("}\n")
}

// validateFacts checks the facts of one message entry: a command entry
// declares command facts and no frame facts, a frame entry the reverse.
func validateFacts(isCommand bool, m *message) error {
	if isCommand {
		if err := validateCommandFacts(m); err != nil {
			return err
		}
		if m.hasFrameFacts() {
			return fmt.Errorf("client_to_server %q: content, content_reason and message_family describe a frame and belong on server_to_client only", m.Wire)
		}
		return nil
	}
	if m.hasCommandFacts() {
		return fmt.Errorf("server_to_client %q: deadline and capability describe a command and belong on client_to_server only", m.Wire)
	}
	return validateFrameFacts(m)
}
