// genprotocol generates the WebSocket protocol message-type constant files
// for both the Go server and the TypeScript client from the single source of
// truth at protocol/schema.json.
//
// Usage (from the Server/ directory):
//
//	go run ./cmd/genprotocol
//
// or via make:
//
//	make protocol-generate   # regenerate both outputs
//	make protocol-verify     # fail if committed outputs are stale (CI)
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/format"
	"io"
	"log"
	"os"
	"strings"
)

type message struct {
	Wire              string `json:"wire"`
	Go                string `json:"go"`
	TS                string `json:"ts"`
	Note              string `json:"note,omitempty"`
	GoTrailingComment string `json:"go_trailing_comment,omitempty"`

	// Facts a client_to_server entry declares about its command. They are
	// rejected on every other kind of entry (see validateCommandFacts).
	Deadline       string `json:"deadline,omitempty"`
	DeadlineReason string `json:"deadline_reason,omitempty"`
	Capability     string `json:"capability,omitempty"`

	// Facts a server_to_client entry declares about its frame (see facts.go).
	// Content is a pointer so a missing fact is told apart from false.
	Content       *bool  `json:"content,omitempty"`
	ContentReason string `json:"content_reason,omitempty"`
	MessageFamily bool   `json:"message_family,omitempty"`
}

// enum is a closed set of wire values for one payload field. The Go side
// gets a named string type, the TypeScript side a const object and its value
// union, so neither can send a value the other does not know.
type enum struct {
	Name   string    `json:"name"`
	Go     string    `json:"go"`
	TS     string    `json:"ts"`
	Values []message `json:"values"`
}

// errorCodes lists every code an error reply can carry. REST codes become
// the typed httperr.Code, so a handler cannot answer with a code the schema
// does not know; WebSocket codes keep their ws.ErrCode* names.
type errorCodes struct {
	Comment string    `json:"$comment"`
	REST    []message `json:"rest"`
	WS      []message `json:"ws"`
}

type schema struct {
	Comment        string     `json:"$comment"`
	Version        int        `json:"version"`
	ProtocolEpoch  int        `json:"protocol_epoch"`
	ClientToServer []message  `json:"client_to_server"`
	ServerToClient []message  `json:"server_to_client"`
	Enums          []enum     `json:"enums"`
	ErrorCodes     errorCodes `json:"error_codes"`
}

func main() {
	schemaPath := flag.String("schema", "../protocol/schema.json", "path to the protocol schema")
	goOut := flag.String("go-out", "ws/message_types.go", "path to the generated Go file")
	codesOut := flag.String("codes-out", "httperr/codes.go", "path to the generated REST error code file")
	tsOut := flag.String("ts-out", "../Client/src/lib/protocolTypes.ts", "path to the generated TypeScript file")
	flag.Parse()

	raw, err := os.ReadFile(*schemaPath)
	if err != nil {
		log.Fatalf("read schema: %v", err)
	}
	s, err := decodeSchema(bytes.NewReader(raw))
	if err != nil {
		log.Fatalf("parse schema: %v", err)
	}
	if err := validate(s); err != nil {
		log.Fatalf("invalid schema: %v", err)
	}

	goSrc, err := renderGo(s)
	if err != nil {
		log.Fatalf("render Go: %v", err)
	}
	if err := os.WriteFile(*goOut, goSrc, 0o644); err != nil {
		log.Fatalf("write %s: %v", *goOut, err)
	}
	codesSrc, err := renderCodes(s)
	if err != nil {
		log.Fatalf("render REST error codes: %v", err)
	}
	if err := os.WriteFile(*codesOut, codesSrc, 0o644); err != nil {
		log.Fatalf("write %s: %v", *codesOut, err)
	}
	if err := os.WriteFile(*tsOut, []byte(renderTS(s)), 0o644); err != nil {
		log.Fatalf("write %s: %v", *tsOut, err)
	}
	fmt.Printf("generated %s (%d client→server, %d server→client, %d enums, %d WS error codes), %s (%d REST error codes) and %s\n",
		*goOut, len(s.ClientToServer), len(s.ServerToClient), len(s.Enums), len(s.ErrorCodes.WS),
		*codesOut, len(s.ErrorCodes.REST), *tsOut)
}

// decodeSchema reads the schema, refusing a key the generator does not know so a typo in a fact
// name fails generation instead of being dropped.
func decodeSchema(r io.Reader) (schema, error) {
	var s schema
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil {
		return schema{}, err
	}
	return s, nil
}

func validate(s schema) error {
	if s.ProtocolEpoch < 1 {
		return fmt.Errorf("protocol_epoch must be >= 1, got %d", s.ProtocolEpoch)
	}
	goNames := map[string]bool{}
	for i, list := range [][]message{s.ClientToServer, s.ServerToClient} {
		tsNames := map[string]bool{}
		for j := range list {
			m := &list[j]
			if m.Wire == "" || m.Go == "" || m.TS == "" {
				return fmt.Errorf("entry %+v: wire, go, and ts are all required", *m)
			}
			if err := validateFacts(i == 0, m); err != nil {
				return err
			}
			if goNames[m.Go] {
				return fmt.Errorf("duplicate Go constant %q", m.Go)
			}
			goNames[m.Go] = true
			if tsNames[m.TS] {
				return fmt.Errorf("duplicate TS key %q within one direction", m.TS)
			}
			tsNames[m.TS] = true
		}
	}
	for _, e := range s.Enums {
		if err := validateEnum(e, goNames); err != nil {
			return err
		}
	}
	if err := validateCodes("ws", s.ErrorCodes.WS, goNames); err != nil {
		return err
	}
	// REST codes live in their own package, so their Go names only need to
	// be unique among themselves.
	return validateCodes("rest", s.ErrorCodes.REST, map[string]bool{})
}

// validateCodes checks one error code list: every field set, no Go name, TS key or wire value twice, and the
// TS key equal to the wire value.
func validateCodes(list string, codes []message, goNames map[string]bool) error {
	if len(codes) == 0 {
		return fmt.Errorf("error_codes.%s: at least one code is required", list)
	}
	wires := map[string]bool{}
	for i := range codes {
		c := &codes[i]
		if c.Wire == "" || c.Go == "" || c.TS == "" {
			return fmt.Errorf("error_codes.%s entry %+v: wire, go, and ts are all required", list, *c)
		}
		if c.hasCommandFacts() || c.hasFrameFacts() {
			return fmt.Errorf("error_codes.%s %q: command and frame facts belong on client_to_server and server_to_client entries only", list, c.Wire)
		}
		if c.TS != c.Wire {
			return fmt.Errorf("error_codes.%s %q: ts must equal wire, got %q", list, c.Wire, c.TS)
		}
		if goNames[c.Go] {
			return fmt.Errorf("duplicate Go identifier %q", c.Go)
		}
		goNames[c.Go] = true
		if wires[c.Wire] {
			return fmt.Errorf("error_codes.%s: duplicate code %q", list, c.Wire)
		}
		wires[c.Wire] = true
	}
	return nil
}

func writeNote(b *strings.Builder, indent, note string) {
	if note == "" {
		return
	}
	line := ""
	for word := range strings.FieldsSeq(note) {
		if line != "" && len(line)+1+len(word) > 76-len(indent) {
			b.WriteString(indent + "// " + line + "\n")
			line = ""
		}
		if line != "" {
			line += " "
		}
		line += word
	}
	b.WriteString(indent + "// " + line + "\n")
}

func validateEnum(e enum, goNames map[string]bool) error {
	if e.Name == "" || e.Go == "" || e.TS == "" || len(e.Values) == 0 {
		return fmt.Errorf("enum %+v: name, go, ts and at least one value are required", e)
	}
	if goNames[e.Go] {
		return fmt.Errorf("duplicate Go identifier %q", e.Go)
	}
	goNames[e.Go] = true
	tsNames, wires := map[string]bool{}, map[string]bool{}
	for i := range e.Values {
		v := &e.Values[i]
		if v.Wire == "" || v.Go == "" || v.TS == "" {
			return fmt.Errorf("enum %s value %+v: wire, go, and ts are all required", e.Name, *v)
		}
		if v.hasCommandFacts() || v.hasFrameFacts() {
			return fmt.Errorf("enum %s value %q: command and frame facts belong on client_to_server and server_to_client entries only", e.Name, v.Wire)
		}
		if goNames[v.Go] {
			return fmt.Errorf("duplicate Go identifier %q", v.Go)
		}
		goNames[v.Go] = true
		if tsNames[v.TS] || wires[v.Wire] {
			return fmt.Errorf("enum %s: duplicate value %q/%q", e.Name, v.TS, v.Wire)
		}
		tsNames[v.TS], wires[v.Wire] = true, true
	}
	return nil
}

func header(comment string) string {
	return "// Code generated by cmd/genprotocol from protocol/schema.json; DO NOT EDIT.\n" +
		comment + "\n"
}

func renderGo(s schema) ([]byte, error) {
	var b strings.Builder
	b.WriteString(header("//\n// WebSocket protocol message type constants — single source of truth for\n" +
		"// both Server (Go) and Client (TypeScript). Edit protocol/schema.json\n" +
		"// and run `make protocol-generate` (see Server/Makefile)."))
	b.WriteString("\npackage ws\n\n")
	b.WriteString("// ProtocolEpoch is the wire epoch this server speaks. The auth handshake\n")
	b.WriteString("// negotiates on it (serve_auth.go); see docs/protocol.md, Compatibility.\n")
	fmt.Fprintf(&b, "const ProtocolEpoch = %d\n\n", s.ProtocolEpoch)

	writeBlock := func(title string, msgs []message) {
		b.WriteString("// " + title + "\nconst (\n")
		for i := range msgs {
			m := &msgs[i]
			b.WriteString("\t" + m.Go + " = " + fmt.Sprintf("%q", m.Wire))
			switch {
			case m.GoTrailingComment != "":
				b.WriteString(" " + m.GoTrailingComment)
			case m.Note != "":
				b.WriteString(" // " + m.Note)
			}
			b.WriteString("\n")
		}
		b.WriteString(")\n")
	}

	writeBlock("Client → Server message types (received by handlers).", s.ClientToServer)
	b.WriteString("\n")
	writeBlock("Server → Client message types (sent in broadcasts/responses).", s.ServerToClient)

	writeCommandFacts(&b, s.ClientToServer)
	writeFrameFacts(&b, s.ServerToClient)

	for _, e := range s.Enums {
		fmt.Fprintf(&b, "\n// %s is the closed set of values for %s.\ntype %s string\n\nconst (\n", e.Go, e.Name, e.Go)
		for i := range e.Values {
			v := &e.Values[i]
			fmt.Fprintf(&b, "\t%s %s = %q", v.Go, e.Go, v.Wire)
			if v.Note != "" {
				b.WriteString(" // " + v.Note)
			}
			b.WriteString("\n")
		}
		b.WriteString(")\n")
	}

	b.WriteString("\n// WebSocket error codes: the code field of an error frame (buildErrorMsg).\nconst (\n")
	for i := range s.ErrorCodes.WS {
		c := &s.ErrorCodes.WS[i]
		writeNote(&b, "\t", c.Note)
		fmt.Fprintf(&b, "\t%s = %q\n", c.Go, c.Wire)
	}
	b.WriteString(")\n")

	return format.Source([]byte(b.String()))
}

func renderCodes(s schema) ([]byte, error) {
	var b strings.Builder
	b.WriteString(header("//\n// REST error codes — single source of truth for both Server (Go) and\n" +
		"// Client (TypeScript). Edit error_codes in protocol/schema.json and run\n" +
		"// `make protocol-generate` (see Server/Makefile)."))
	b.WriteString("\npackage httperr\n\n")
	b.WriteString("// Code is the error field of a JSON error reply. Every value is a constant\n")
	b.WriteString("// below; the reply-helpers invariant refuses a code spelt as a literal.\n")
	b.WriteString("type Code string\n\nconst (\n")
	for i := range s.ErrorCodes.REST {
		c := &s.ErrorCodes.REST[i]
		writeNote(&b, "\t", c.Note)
		fmt.Fprintf(&b, "\t%s Code = %q\n", c.Go, c.Wire)
	}
	b.WriteString(")\n")
	return format.Source([]byte(b.String()))
}

func tsBanner(b *strings.Builder, title string) {
	b.WriteString("\n// " + strings.Repeat("-", 75) + "\n")
	b.WriteString("// " + title + "\n")
	b.WriteString("// " + strings.Repeat("-", 75) + "\n\n")
}

func tsConstFooter(b *strings.Builder, name string) {
	b.WriteString("} as const;\n\n")
	b.WriteString("export type " + name + "Value = (typeof " + name + ")[keyof typeof " + name + "];\n")
}

// writeTSBlock emits one const object of wire values, with each note as a trailing comment.
func writeTSBlock(b *strings.Builder, title, name string, msgs []message) {
	tsBanner(b, title)
	b.WriteString("export const " + name + " = {\n")
	for i := range msgs {
		m := &msgs[i]
		b.WriteString("  " + m.TS + ": " + fmt.Sprintf("%q", m.Wire) + ",")
		if m.Note != "" {
			b.WriteString(" // " + m.Note)
		}
		b.WriteString("\n")
	}
	tsConstFooter(b, name)
}

// writeTSCodes emits one const object of error codes, with each note above its entry.
func writeTSCodes(b *strings.Builder, title, name string, codes []message) {
	tsBanner(b, title)
	b.WriteString("export const " + name + " = {\n")
	for i := range codes {
		c := &codes[i]
		writeNote(b, "  ", c.Note)
		b.WriteString("  " + c.TS + ": " + fmt.Sprintf("%q", c.Wire) + ",\n")
	}
	tsConstFooter(b, name)
}

func writeTSEnum(b *strings.Builder, e *enum) {
	tsBanner(b, e.Name+" — the closed set of values")
	b.WriteString("export const " + e.TS + " = {\n")
	for i := range e.Values {
		v := &e.Values[i]
		b.WriteString("  " + v.TS + ": " + fmt.Sprintf("%q", v.Wire) + ",")
		if v.Note != "" {
			b.WriteString(" // " + v.Note)
		}
		b.WriteString("\n")
	}
	tsConstFooter(b, e.TS)
}

func renderTS(s schema) string {
	var b strings.Builder
	b.WriteString(header("//\n// Shared WebSocket protocol message type constants — single source of truth\n" +
		"// for both Server (Go) and Client (TypeScript). Edit protocol/schema.json\n" +
		"// and run `make protocol-generate` in Server/.\n//\n" +
		"// Usage:  import { MessageType } from \"@lib/protocolTypes\";\n" +
		"//         ws.send({ type: MessageType.CHAT_SEND, payload: { ... } });"))

	b.WriteString("\n// The wire epoch this client speaks; sent in the auth frame and checked by\n")
	b.WriteString("// the server. See docs/protocol.md, Compatibility.\n")
	fmt.Fprintf(&b, "export const PROTOCOL_EPOCH = %d;\n", s.ProtocolEpoch)
	writeTSBlock(&b, "Server → Client message types", "ServerMessageType", s.ServerToClient)
	writeTSBlock(&b, "Client → Server message types", "ClientMessageType", s.ClientToServer)

	tsBanner(&b, "Unified MessageType — all message types in one object for convenience")
	b.WriteString("export const MessageType = {\n  ...ServerMessageType,\n  ...ClientMessageType,\n} as const;\n\n")
	b.WriteString("export type MessageTypeValue = (typeof MessageType)[keyof typeof MessageType];\n")

	for i := range s.Enums {
		writeTSEnum(&b, &s.Enums[i])
	}
	writeTSCodes(&b, "REST error codes — the error field of a JSON error reply", "RestErrorCode", s.ErrorCodes.REST)
	writeTSCodes(&b, "WebSocket error codes — the code field of an error frame", "WsErrorCode", s.ErrorCodes.WS)
	return b.String()
}
