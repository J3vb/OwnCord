// Package plugin implements the OwnCord plugin runtime: manifests, the registry
// and lifecycle, on-disk loading, and the capability-scoped `commands` host API.
// The default build ships a stub runtime; `-tags wazero` builds the real Wazero
// one.
package plugin

import (
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
)

// pluginNameRegexp keeps names safe for URL paths, filesystem paths and logs.
var pluginNameRegexp = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// pluginCommandRegexp matches the lowercase form the dispatcher normalizes to.
var pluginCommandRegexp = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

// maxManifestCommands caps how many commands one plugin may claim.
const maxManifestCommands = 64

// Manifest is the parsed plugin.json metadata.
type Manifest struct {
	Name        string        `json:"name"`
	Version     string        `json:"version"`
	Author      string        `json:"author"`
	Description string        `json:"description"`
	Entrypoint  string        `json:"entrypoint"` // relative .wasm path
	Permissions []string      `json:"permissions"`
	Commands    []CommandSpec `json:"commands"`
	Resources   Resources     `json:"resources"`
	UI          UISpec        `json:"ui"`
}

// CommandSpec is one declared slash command; it is the per-command ACL, so a
// guest cannot claim a name its manifest never listed. Unknown JSON keys are ignored.
type CommandSpec struct {
	Name string `json:"name"`
}

// Resources caps the plugin's runtime budget; zero means the PluginsConfig default.
type Resources struct {
	MaxMemoryMB int `json:"max_memory_mb"`
	CPUBudgetMs int `json:"cpu_budget_ms"`
}

// UISpec describes the reserved client-side rendering surface. It is validated
// (tab assets must be canonical relative paths) but nothing serves it.
type UISpec struct {
	Tabs []UITab `json:"tabs"`
}

// UITab is a single iframe-rendered plugin tab.
type UITab struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Asset string `json:"asset"` // relative html path
}

// Capability is a permission name a plugin may request.
type Capability string

// CapCommands is the only capability the runtime grants. CapEvents, CapStorage,
// CapHTTP and CapUI are reserved: a manifest may declare them, so plugins built
// against the earlier manifest schema keep loading, but they grant nothing — no
// host import, route or store backs them.
const (
	CapCommands Capability = "commands"
	CapEvents   Capability = "events"
	CapStorage  Capability = "storage"
	CapHTTP     Capability = "http"
	CapUI       Capability = "ui"
)

// validCapabilities is the closed set of capability names a manifest may declare,
// reserved ones included.
var validCapabilities = map[Capability]bool{
	CapCommands: true,
	CapEvents:   true,
	CapStorage:  true,
	CapHTTP:     true,
	CapUI:       true,
}

// ParseManifest decodes a plugin.json byte slice and validates required fields.
func ParseManifest(raw []byte) (*Manifest, error) {
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("plugin manifest: invalid JSON: %w", err)
	}
	if err := m.Validate(); err != nil {
		return nil, err
	}
	return &m, nil
}

// Validate enforces the manifest schema.
func (m *Manifest) Validate() error {
	if strings.TrimSpace(m.Name) == "" {
		return fmt.Errorf("plugin manifest: name is required")
	}
	if !pluginNameRegexp.MatchString(m.Name) {
		return fmt.Errorf("plugin manifest: name %q must match %s", m.Name, pluginNameRegexp.String())
	}
	if strings.TrimSpace(m.Version) == "" {
		return fmt.Errorf("plugin manifest: version is required")
	}
	if len(m.Version) > 64 {
		return fmt.Errorf("plugin manifest: version too long (max 64)")
	}
	if strings.TrimSpace(m.Entrypoint) == "" {
		return fmt.Errorf("plugin manifest: entrypoint is required")
	}
	if !strings.HasSuffix(m.Entrypoint, ".wasm") {
		return fmt.Errorf("plugin manifest: entrypoint %q must end in .wasm", m.Entrypoint)
	}
	if err := validateRelativePath(m.Entrypoint); err != nil {
		return fmt.Errorf("plugin manifest: entrypoint: %w", err)
	}
	for _, p := range m.Permissions {
		if !validCapabilities[Capability(p)] {
			return fmt.Errorf("plugin manifest: unknown permission %q", p)
		}
	}
	if err := m.validateCommands(); err != nil {
		return err
	}
	if m.Resources.MaxMemoryMB < 0 || m.Resources.CPUBudgetMs < 0 {
		return fmt.Errorf("plugin manifest: resources must be non-negative")
	}
	for i, t := range m.UI.Tabs {
		if strings.TrimSpace(t.ID) == "" {
			return fmt.Errorf("plugin manifest: ui.tabs[%d].id is required", i)
		}
		if strings.TrimSpace(t.Asset) == "" {
			return fmt.Errorf("plugin manifest: ui.tabs[%d].asset is required", i)
		}
		if err := validateRelativePath(t.Asset); err != nil {
			return fmt.Errorf("plugin manifest: ui.tabs[%d].asset: %w", i, err)
		}
	}
	return nil
}

// validateRelativePath rejects absolute paths, "..", NUL, backslashes and
// anything path.Clean would alter.
func validateRelativePath(p string) error {
	if p == "" {
		return fmt.Errorf("path is empty")
	}
	if strings.ContainsRune(p, 0) {
		return fmt.Errorf("path contains NUL byte")
	}
	if strings.ContainsRune(p, '\\') {
		return fmt.Errorf("path contains backslash; use forward slashes only")
	}
	if strings.HasPrefix(p, "/") {
		return fmt.Errorf("path %q must be relative", p)
	}
	cleaned := path.Clean(p)
	if cleaned != p {
		return fmt.Errorf("path %q is not in canonical form (clean: %q)", p, cleaned)
	}
	if cleaned == "." {
		return fmt.Errorf("path %q refers to the current directory", p)
	}
	if slices.Contains(strings.Split(cleaned, "/"), "..") {
		return fmt.Errorf("path %q contains parent traversal", p)
	}
	return nil
}

func (m *Manifest) validateCommands() error {
	if len(m.Commands) == 0 {
		return nil
	}
	if !m.HasCapability(CapCommands) {
		return fmt.Errorf("plugin manifest: commands declared without the %q permission", CapCommands)
	}
	if len(m.Commands) > maxManifestCommands {
		return fmt.Errorf("plugin manifest: too many commands (%d, max %d)", len(m.Commands), maxManifestCommands)
	}
	seen := make(map[string]bool, len(m.Commands))
	for i, c := range m.Commands {
		if !pluginCommandRegexp.MatchString(c.Name) {
			return fmt.Errorf("plugin manifest: commands[%d].name %q must match %s", i, c.Name, pluginCommandRegexp.String())
		}
		if seen[c.Name] {
			return fmt.Errorf("plugin manifest: duplicate command %q", c.Name)
		}
		seen[c.Name] = true
	}
	return nil
}

// DeclaresCommand reports whether cmd (normalized: lowercase, no leading "/") is declared.
func (m *Manifest) DeclaresCommand(cmd string) bool {
	for _, c := range m.Commands {
		if c.Name == cmd {
			return true
		}
	}
	return false
}

// HasCapability reports whether the manifest declared cap.
func (m *Manifest) HasCapability(cap Capability) bool {
	for _, p := range m.Permissions {
		if Capability(p) == cap {
			return true
		}
	}
	return false
}
