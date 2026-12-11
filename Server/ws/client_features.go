package ws

// Client features: optional capabilities a client declares in its auth frame
// (additive, absent = none). The set is UNTRUSTED input and only ever narrows
// what a socket is sent; it grants nothing. Since protocol epoch 2 every client
// renders forums and syncs call declines across its devices, so "forums" and
// "call_sync" are no longer read; an epoch-2 client may still list them.
const (
	// featureMobile marks the Android app (a phone browser counts as desktop); it
	// only decides the phone icon on the user's status (mergeLivePresence).
	featureMobile = "mobile"
	// featureVoiceRoster marks a client that reads voice_roster: a joiner or resumed socket then gets the
	// other members of its voice channel in voice_roster frames instead of one frame each (voice_roster.go).
	featureVoiceRoster = "voice_roster"

	// maxAuthFeatures and maxAuthFeatureLen bound what the parser reads, so a
	// hostile list costs nothing.
	maxAuthFeatures   = 32
	maxAuthFeatureLen = 32
)

type clientFeatures struct {
	mobile      bool
	voiceRoster bool
}

func parseClientFeatures(raw []string) clientFeatures {
	var f clientFeatures
	for i, name := range raw {
		if i >= maxAuthFeatures {
			break
		}
		if len(name) > maxAuthFeatureLen {
			continue
		}
		switch name {
		case featureMobile:
			f.mobile = true
		case featureVoiceRoster:
			f.voiceRoster = true
		}
	}
	return f
}

const channelTypeForum = "forum"
