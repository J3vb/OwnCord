package livekitproc

import (
	"context"
	"log/slog"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// newKeysVersion is the first livekit-server release that accepts the options OwnCord adds for it
// (token_revocation, rtc.flexfec.downstream_enabled). An older release refuses to start on an option it does not know.
const newKeysVersion = "1.14.0"

// versionProbeTimeout bounds `livekit-server --version` on an operator's own binary.
const versionProbeTimeout = 3 * time.Second

// acceptsNewKeys reports whether the livekit-server this process runs takes the options from newKeysVersion
// on: the configured or pinned download, or what an operator's own binary reports for --version. A version
// it cannot tell counts as older, so LiveKit always starts.
func (p *Process) acceptsNewKeys() bool {
	version := p.cfg.LiveKitVersion
	switch {
	case p.cfg.LiveKitBinaryPath != "":
		version = probeVersion(p.cfg.LiveKitBinaryPath)
	case version == "":
		version = DefaultVersion
	}
	if versionAtLeast(version, newKeysVersion) {
		return true
	}
	slog.Warn("livekit: livekit-server is older than 1.14.0 or its version is unknown, leaving out the options it would refuse",
		"version", version, "hint", "video repair is then off, and removed participants are cut off by OwnCord's own check within a few seconds")
	return false
}

// probeVersion runs `<bin> --version` and returns its last word ("livekit-server version 1.14.0" gives
// "1.14.0"), or "" when it fails or says nothing.
func probeVersion(bin string) string {
	ctx, cancel := context.WithTimeout(context.Background(), versionProbeTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "--version").Output()
	if err != nil {
		return ""
	}
	fields := strings.Fields(string(out))
	if len(fields) == 0 {
		return ""
	}
	return fields[len(fields)-1]
}

// versionAtLeast compares dotted release numbers ("1.14.0", "v1.13.11"); anything unparseable is not at
// least min.
func versionAtLeast(version, minimum string) bool {
	have, ok := parseVersion(version)
	if !ok {
		return false
	}
	want, _ := parseVersion(minimum)
	for i := range want {
		if have[i] != want[i] {
			return have[i] > want[i]
		}
	}
	return true
}

func parseVersion(s string) (parts [3]int, ok bool) {
	fields := strings.Split(strings.TrimPrefix(strings.TrimSpace(s), "v"), ".")
	if len(fields) != 3 {
		return parts, false
	}
	for i, f := range fields {
		n, err := strconv.Atoi(f)
		if err != nil || n < 0 {
			return parts, false
		}
		parts[i] = n
	}
	return parts, true
}

// newKeysBlock is the generated config's options from newKeysVersion on, or nothing for an older release.
func newKeysBlock(newKeys bool) string {
	if !newKeys {
		return ""
	}
	return `# A participant OwnCord removes (kick, ban, leave) cannot connect again with a
# token issued before the removal. The TTL outlives OwnCord's 5-minute tokens.
token_revocation:
  enabled: true
  ttl: 12m
`
}

// newRTCKeysBlock is the rtc section's options from newKeysVersion on, or nothing for an older release.
func newRTCKeysBlock(newKeys bool) string {
	if !newKeys {
		return ""
	}
	return `  # Lets members' apps ask for repair packets on the video they receive
  # (adaptive: only while their link loses packets). The admin switch
  # voice_video_fec_enabled decides whether the apps ask.
  flexfec:
    downstream_enabled: true
`
}
