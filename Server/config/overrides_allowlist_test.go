package config_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/config"
)

// plugins.http_allowlist is reserved (it loads but no plugin can make web
// requests), yet the panel still saves it, so its entries must stay bare
// hostnames under the same list caps as every other list key.
const allowlistKey = "plugins.http_allowlist"

func TestValidateOverrides_HTTPAllowlistAcceptsBareHostnames(t *testing.T) {
	t.Parallel()
	full := make([]string, 100)
	for i := range full {
		full[i] = fmt.Sprintf("host%d.example.com", i)
	}
	cases := map[string]any{
		"string list":       []string{"api.example.com", "localhost", "xn--bcher-kva.example"},
		"JSON-decoded list": []any{"api.example.com", "cdn.example.org"},
		"empty list":        []string{},
		"at the list cap":   full,
		"255-byte entry":    []string{strings.Repeat("a", 255)},
	}
	for name, value := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			if err := config.ValidateOverrides(map[string]any{allowlistKey: value}); err != nil {
				t.Errorf("ValidateOverrides(%s=%#v) = %v, want nil", allowlistKey, value, err)
			}
		})
	}
}

func TestValidateOverrides_HTTPAllowlistRejectsNonHostnames(t *testing.T) {
	t.Parallel()
	overCap := make([]string, 101)
	for i := range overCap {
		overCap[i] = fmt.Sprintf("host%d.example.com", i)
	}
	cases := map[string]any{
		"empty entry":         []string{""},
		"wildcard":            []string{"*.example.com"},
		"port":                []string{"api.example.com:443"},
		"URL with path":       []string{"https://api.example.com/v1"},
		"inner space":         []string{"api example.com"},
		"leading space":       []string{" api.example.com"},
		"tab":                 []string{"api.example.com\t"},
		"newline":             []string{"api.example.com\nevil.example"},
		"NUL byte":            []string{"api.example.com\x00"},
		"escape character":    []string{"api\x1b.example.com"},
		"over the list cap":   overCap,
		"256-byte entry":      []string{strings.Repeat("a", 256)},
		"non-string in list":  []any{"api.example.com", 42},
		"bare string":         "api.example.com",
		"bad entry among ok":  []any{"api.example.com", "*.example.com"},
		"JSON-decoded port":   []any{"api.example.com:8443"},
		"JSON-decoded scheme": []any{"http://api.example.com"},
	}
	for name, value := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			err := config.ValidateOverrides(map[string]any{allowlistKey: value})
			if !errors.Is(err, config.ErrInvalidValue) {
				t.Errorf("ValidateOverrides(%s=%#v) = %v, want ErrInvalidValue", allowlistKey, value, err)
			}
		})
	}
}

// A null value clears the key rather than validating it.
func TestValidateOverrides_HTTPAllowlistNullClearsKey(t *testing.T) {
	t.Parallel()
	if err := config.ValidateOverrides(map[string]any{allowlistKey: nil}); err != nil {
		t.Errorf("ValidateOverrides(%s=nil) = %v, want nil", allowlistKey, err)
	}
}
