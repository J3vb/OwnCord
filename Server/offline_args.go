package main

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"slices"
	"strings"

	"github.com/J3vb/OwnCord/Server/config"
	"github.com/J3vb/OwnCord/Server/internal/app"
)

// offlineCommands are the subcommands main runs in place of the server. Each reads the configuration
// the server would (config.yaml, the panel's overrides, the OWNCORD_* environment) and none writes a
// default config.yaml, so each works in a `docker run --rm` that mounts only the data volume.
var offlineCommands = []string{"healthcheck", "token", "restore", "config", "owner-recovery"}

// offlineInvocation is one offline command line with --config taken out.
type offlineInvocation struct {
	command  string
	cfgPath  string
	explicit bool // cfgPath came from --config, so it must exist
	args     []string
}

// parseOffline reads os.Args[1:]. ok is false when the line names no offline command, which starts the
// server. --config <path> (or --config=<path>, -config) may stand before or after the command; it is
// taken out wherever it is, up to a literal "--", so the command's own flag parsing never sees it.
func parseOffline(args []string) (inv offlineInvocation, ok bool, err error) {
	inv.cfgPath = config.DefaultPath
	rest := make([]string, 0, len(args))
	for len(args) > 0 {
		arg := args[0]
		if arg == "--" {
			rest = append(rest, args...)
			break
		}
		args = args[1:]
		name, value, hasValue := strings.Cut(arg, "=")
		if name != "--config" && name != "-config" {
			rest = append(rest, arg)
			continue
		}
		if inv.explicit {
			return offlineInvocation{}, false, errors.New("--config given more than once")
		}
		if !hasValue {
			if len(args) == 0 {
				return offlineInvocation{}, false, errors.New("--config needs a path")
			}
			value, args = args[0], args[1:]
		}
		if value == "" {
			return offlineInvocation{}, false, errors.New("--config needs a path")
		}
		inv.cfgPath, inv.explicit = value, true
	}
	if len(rest) == 0 || !slices.Contains(offlineCommands, rest[0]) {
		if inv.explicit {
			return offlineInvocation{}, false, fmt.Errorf(
				"--config applies to the commands %s; the server itself reads %s in its working directory",
				strings.Join(offlineCommands, ", "), config.DefaultPath)
		}
		return offlineInvocation{}, false, nil
	}
	inv.command, inv.args = rest[0], rest[1:]
	return inv, true, nil
}

// runOffline runs one offline command and returns its exit code.
func runOffline(inv offlineInvocation) int {
	if inv.explicit {
		info, err := os.Stat(inv.cfgPath)
		switch {
		case err != nil:
			fmt.Fprintf(os.Stderr, "error: --config %s: %v\n", inv.cfgPath, err)
			return 1
		case info.IsDir():
			fmt.Fprintf(os.Stderr, "error: --config %s is a directory, want a config.yaml file\n", inv.cfgPath)
			return 1
		}
	}
	// The config package logs one INFO line per applied override; that is noise on a command's output.
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn})))
	switch inv.command {
	case "healthcheck":
		return app.RunHealthcheckCLI(inv.cfgPath)
	case "token":
		return runTokenCLI(inv.cfgPath, inv.args)
	case "restore":
		return runRestoreCLI(inv.cfgPath, inv.args)
	case "config":
		return runConfigCLI(inv.cfgPath, inv.args)
	case "owner-recovery":
		return runOwnerRecoveryCLI(inv.cfgPath, inv.args)
	}
	fmt.Fprintf(os.Stderr, "error: unknown command %q\n", inv.command)
	return 2
}
