package service

import (
	"errors"
	"fmt"
	"strings"

	"github.com/J3vb/OwnCord/Server/db"
)

// VoiceVideoFECEnabledKey is the server switch for downstream video repair (FlexFEC, "true"/"false"): members'
// apps ask the media server to add repair packets to the video they receive while their link loses packets.
// A missing row means on.
const VoiceVideoFECEnabledKey = "voice_video_fec_enabled"

// VoiceVideoFECEnabled reads a stored value: on when blank or unparseable.
func VoiceVideoFECEnabled(stored string) bool { return onUnlessFalse(stored) }

// VoiceVideoFECEnabledFromRead interprets a read of VoiceVideoFECEnabledKey: a missing row is on; any other
// error is on too, returned for the caller to log.
func VoiceVideoFECEnabledFromRead(stored string, err error) (enabled bool, readErr error) {
	return onUnlessFalseFromRead(VoiceVideoFECEnabledKey, stored, err)
}

// onUnlessFalse reads a switch that is on by default: on when blank or unparseable, so a damaged row never
// turns it off on a guess (the admin panel writes only "true" or "false").
func onUnlessFalse(stored string) bool {
	if strings.TrimSpace(stored) == "" {
		return true
	}
	v, err := parseBooleanSettingValue(stored)
	return err != nil || v
}

// onUnlessFalseFromRead interprets a read of key, a switch that is on by default: a missing row is on; any
// other error is on too, returned for the caller to log.
func onUnlessFalseFromRead(key, stored string, err error) (enabled bool, readErr error) {
	if err != nil {
		if errors.Is(err, db.ErrNotFound) {
			return true, nil
		}
		return true, fmt.Errorf("read %s: %w", key, err)
	}
	return onUnlessFalse(stored), nil
}
