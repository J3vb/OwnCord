package main

import (
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/J3vb/OwnCord/Server/service"
)

// genSettings renders service.SettingsSchema, the table GET /admin/api/settings/schema serves, so the
// reference cannot list a default or a limit the server does not apply.
func genSettings(w io.Writer) error {
	schema := service.SettingsSchema()
	if len(schema) == 0 {
		return errors.New("service.SettingsSchema returned no settings")
	}
	rows := make([][]string, 0, len(schema))
	for _, s := range schema {
		rows = append(rows, []string{code(s.Key), string(s.Kind), settingDefault(s), settingLimits(s), yesNo(s.OwnerOnly), yesNo(s.Client)})
	}
	printf(w, "Generated from `service.SettingsSchema` by %s — do not edit by hand; `make docs-verify` fails when it drifts. %d settings. The default is the stored value in force while no row exists.\n\n",
		code(regenCmd), len(rows))
	writeTable(w, []string{"Key", "Kind", "Default", "Accepts", "Owner only", "Sent to apps"}, rows)
	return nil
}

func settingDefault(s service.SettingSchema) string {
	switch {
	case s.Default == nil:
		return "config.yaml's list"
	case *s.Default == "":
		return "blank"
	}
	return code(*s.Default)
}

func settingLimits(s service.SettingSchema) string {
	switch s.Kind {
	case service.SettingInt:
		if s.Min == nil || s.Max == nil {
			return "—"
		}
		var extra []string
		if s.AllowsZero {
			extra = append(extra, "`0`")
		}
		if s.AllowsEmpty {
			extra = append(extra, "blank")
		}
		out := strconv.Itoa(*s.Min) + " to " + strconv.Itoa(*s.Max)
		if len(extra) > 0 {
			out = strings.Join(extra, ", ") + " or " + out
		}
		return out
	case service.SettingEnum:
		return optionNames(s.Options)
	case service.SettingList:
		if len(s.Options) == 0 {
			return "—"
		}
		if len(s.Options) > maxListedOptions {
			return fmt.Sprintf("a list of %d fixed values, see `GET /settings/schema`", len(s.Options))
		}
		return "a list of " + optionNames(s.Options)
	case service.SettingBool:
		return "`true`, `false`, `1`, `0`"
	case service.SettingText, service.SettingChannel:
		return "—"
	}
	return "—"
}

// maxListedOptions is how many choices of a list row the table spells out.
const maxListedOptions = 30

func optionNames(options []string) string {
	names := make([]string, 0, len(options))
	for _, o := range options {
		if o == "" {
			names = append(names, "blank")
			continue
		}
		names = append(names, code(o))
	}
	return strings.Join(names, ", ")
}

func yesNo(b bool) string {
	if b {
		return "yes"
	}
	return "no"
}
