package config

import (
	"errors"
	"fmt"
	"os"
)

// LoadOffline builds the configuration an offline subcommand (`chatserver token`, `restore`) runs
// against: defaults, config.yaml, the panel's overrides file, then the OWNCORD_* environment, the
// layers the server boots with. Unlike Load it writes nothing and generates no LiveKit credential: a
// missing config.yaml is read as empty, which is what `docker run --rm` with only the data volume
// gives, so such a run uses the defaults and its -e variables and leaves no file behind.
func LoadOffline(cfgPath string) (*Config, error) {
	raw, err := os.ReadFile(cfgPath) //nolint:gosec // G304: path from main.go's dispatch, the operator's own --config
	if errors.Is(err, os.ErrNotExist) {
		raw = nil
	} else if err != nil {
		return nil, fmt.Errorf("reading config file %s: %w", cfgPath, err)
	}
	cfg, err := loadBytesWith(raw, cfgPath, nil)
	if err != nil {
		return nil, err
	}
	if raw != nil {
		if err := warnFileKeys(raw, cfgPath); err != nil {
			return nil, err
		}
	}
	return cfg, nil
}
