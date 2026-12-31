package service

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/auth"
	"github.com/J3vb/OwnCord/Server/db"
)

// The Discovery settings: whether this server asks to be shown in the public server list, and what the list
// says about it. Missing rows mean off and blank, so no migration seeds them.
const (
	DiscoveryEnabledKey     = "discovery_enabled"
	DiscoveryDescriptionKey = "discovery_description"
	DiscoveryTagsKey        = "discovery_tags"
	DiscoveryLanguagesKey   = "discovery_languages"
	DiscoveryRegionKey      = "discovery_region"
	// DiscoveryApplyTokenKey holds the code that proves an application for the list comes from this server's
	// owner. The server makes it when Discovery is switched on and clears it when it is switched off; only the
	// owner is shown it, and the public page carries its hash alone.
	DiscoveryApplyTokenKey = "discovery_apply_token"
)

// Limits on the Discovery text; the description counts characters (runes).
const (
	MaxDiscoveryDescriptionLen = 300
	MaxDiscoveryTags           = 5
	MaxDiscoveryLanguages      = 3
)

var (
	discoveryTagOptions = []string{
		"gaming", "community", "friends", "roleplay", "esports", "streaming", "music", "art", "movies-tv", "anime",
		"books", "technology", "programming", "science", "education", "language-learning", "sports", "hobbies",
	}
	// Every ISO 639-1 code.
	discoveryLanguageOptions = strings.Fields(
		"aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee " +
			"el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is " +
			"it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms " +
			"mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk " +
			"sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi " +
			"yo za zh zu")
	discoveryRegionOptions = []string{"", "EU", "NA", "SA", "AS", "OC", "AF"}
)

// DiscoveryListing is what the public discovery page says about this server.
type DiscoveryListing struct {
	Enabled     bool
	Description string
	Tags        []string
	Languages   []string
	Region      string
	// AcceptsNewMembers is false while a person without an invite cannot join: registration is closed or by
	// invite, or a lockdown is on. The list then hides the server until it is true again.
	AcceptsNewMembers bool
	// ApplyTokenHash is the hash of the owner's apply code, blank when there is none.
	ApplyTokenHash string
}

// settingRows reads settings from one read of the whole table.
type settingRows map[string]string

func (r settingRows) GetSetting(_ context.Context, key string) (string, error) {
	if v, ok := r[key]; ok {
		return v, nil
	}
	return "", db.ErrNotFound
}

// Discovery returns the server's listing, taken from one read of the settings so its fields belong together. A
// switch that cannot be read is an error and never "off": off takes the server out of the public list.
func (s *SettingsService) Discovery(ctx context.Context) (DiscoveryListing, error) {
	all, err := s.st.GetAllSettings(ctx)
	if err != nil {
		return DiscoveryListing{}, fmt.Errorf("Discovery: %w", err)
	}
	rows := settingRows(all)
	enabled, err := getBooleanSetting(ctx, rows, DiscoveryEnabledKey, false)
	if err != nil {
		return DiscoveryListing{}, fmt.Errorf("Discovery: %w", err)
	}
	if !enabled {
		return DiscoveryListing{}, nil
	}
	mode, err := RegistrationModeOf(ctx, rows)
	if err != nil {
		return DiscoveryListing{}, fmt.Errorf("Discovery: %w", err)
	}
	lockdown, err := lockdownState(ctx, rows, time.Now())
	if err != nil {
		return DiscoveryListing{}, fmt.Errorf("Discovery: %w", err)
	}
	listing := DiscoveryListing{
		Enabled:           true,
		Description:       rows[DiscoveryDescriptionKey],
		Tags:              splitSettingList(rows[DiscoveryTagsKey]),
		Languages:         splitSettingList(rows[DiscoveryLanguagesKey]),
		Region:            rows[DiscoveryRegionKey],
		AcceptsNewMembers: !lockdown.Active && (mode == RegistrationOpen || mode == RegistrationApproval),
	}
	if code := rows[DiscoveryApplyTokenKey]; code != "" {
		listing.ApplyTokenHash = auth.HashToken(code)
	}
	return listing, nil
}

// withDiscoveryToken adds the apply code to a save that touches the Discovery switch: a new one when it goes on,
// none when it goes off, and the stored one is kept when it was on already. The caller holds s.mu, so two saves
// that switch it on together make one code.
func (s *SettingsService) withDiscoveryToken(ctx context.Context, updates map[string]string) (map[string]string, error) {
	target, touched := updates[DiscoveryEnabledKey]
	if !touched {
		return updates, nil
	}
	code := ""
	if target == "true" {
		all, err := s.st.GetAllSettings(ctx)
		if err != nil {
			return nil, err
		}
		if was, err := getBooleanSetting(ctx, settingRows(all), DiscoveryEnabledKey, false); err == nil && was {
			code = all[DiscoveryApplyTokenKey]
		}
		if code == "" {
			if code, err = auth.GenerateToken(); err != nil {
				return nil, err
			}
		}
	}
	out := maps.Clone(updates)
	out[DiscoveryApplyTokenKey] = code
	return out, nil
}

// normalizeDiscoveryDescription trims the description and requires single-line visible text, as the appeal
// contact does. It is stored and shown as text, so no markup is stripped.
func normalizeDiscoveryDescription(key, value string) (string, error) {
	return normalizeVisibleLine(key, value, MaxDiscoveryDescriptionLen)
}

// normalizeVisibleLine trims value and requires single-line visible text of at most maxLen characters: no
// control characters, invisible characters or stacked combining marks. Empty is allowed.
func normalizeVisibleLine(key, value string, maxLen int) (string, error) {
	if len(value) > maxLen*4 {
		return "", fmt.Errorf("%s must be at most %d characters", key, maxLen)
	}
	line := auth.CollapseSpaces(value)
	if err := auth.ValidateVisibleText(line); err != nil {
		return "", fmt.Errorf("%s %w", key, err)
	}
	if utf8.RuneCountInString(line) > maxLen {
		return "", fmt.Errorf("%s must be at most %d characters", key, maxLen)
	}
	return line, nil
}

// normalizeDiscoveryTags stores the chosen tags in the fixed list's order.
func normalizeDiscoveryTags(key, value string) (string, error) {
	chosen, err := parseChoices(key, value, discoveryTagOptions, MaxDiscoveryTags)
	if err != nil {
		return "", err
	}
	slices.SortFunc(chosen, func(a, b string) int {
		return slices.Index(discoveryTagOptions, a) - slices.Index(discoveryTagOptions, b)
	})
	return strings.Join(chosen, ","), nil
}

// normalizeDiscoveryLanguages keeps the owner's order: the first language is the main one.
func normalizeDiscoveryLanguages(key, value string) (string, error) {
	chosen, err := parseChoices(key, value, discoveryLanguageOptions, MaxDiscoveryLanguages)
	return strings.Join(chosen, ","), err
}

func normalizeDiscoveryRegion(key, value string) (string, error) {
	region := strings.ToUpper(strings.TrimSpace(value))
	if !slices.Contains(discoveryRegionOptions, region) {
		return "", fmt.Errorf("%s: must be blank or one of %s", key, strings.Join(discoveryRegionOptions[1:], ", "))
	}
	return region, nil
}

// parseChoices reads a comma-separated list of at most limit different values of options.
func parseChoices(key, value string, options []string, limit int) ([]string, error) {
	var chosen []string
	for part := range strings.SplitSeq(value, ",") {
		choice := strings.ToLower(strings.TrimSpace(part))
		if choice == "" || slices.Contains(chosen, choice) {
			continue
		}
		if !slices.Contains(options, choice) {
			return nil, fmt.Errorf("%s: %q is not one of the choices", key, choice)
		}
		if len(chosen) == limit {
			return nil, fmt.Errorf("%s: choose at most %d", key, limit)
		}
		chosen = append(chosen, choice)
	}
	return chosen, nil
}

// splitSettingList reads a stored comma-separated list; a blank row is an empty list, never nil.
func splitSettingList(stored string) []string {
	if stored == "" {
		return []string{}
	}
	return strings.Split(stored, ",")
}
