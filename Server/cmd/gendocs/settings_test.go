package main

import (
	"testing"

	"github.com/J3vb/OwnCord/Server/service"
)

// TestSettingLimits pins how a schema row's accepted values read in the generated table.
func TestSettingLimits(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		row  service.SettingSchema
		want string
	}{
		{"plain range", service.SettingSchema{Kind: service.SettingInt, Min: new(1), Max: new(60)}, "1 to 60"},
		{"zero below the range", service.SettingSchema{Kind: service.SettingInt, Min: new(2), Max: new(1000), AllowsZero: true}, "`0` or 2 to 1000"},
		{"blank", service.SettingSchema{Kind: service.SettingInt, Min: new(0), Max: new(1440), AllowsEmpty: true}, "blank or 0 to 1440"},
		{"enum with blank", service.SettingSchema{Kind: service.SettingEnum, Options: []string{"", "all"}}, "blank, `all`"},
		{"switch", service.SettingSchema{Kind: service.SettingBool}, "`true`, `false`, `1`, `0`"},
		{"list with choices", service.SettingSchema{Kind: service.SettingList, Options: []string{"art", "music"}}, "a list of `art`, `music`"},
		{"list with many choices", service.SettingSchema{Kind: service.SettingList, Options: make([]string, 31)}, "a list of 31 fixed values, see `GET /settings/schema`"},
		{"free list", service.SettingSchema{Kind: service.SettingList}, "—"},
		{"text", service.SettingSchema{Kind: service.SettingText}, "—"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := settingLimits(tt.row); got != tt.want {
				t.Errorf("settingLimits = %q, want %q", got, tt.want)
			}
		})
	}
	if got := settingDefault(service.SettingSchema{}); got != "config.yaml's list" {
		t.Errorf("null default = %q", got)
	}
}
