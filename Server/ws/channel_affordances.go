package ws

import "github.com/J3vb/OwnCord/Server/permissions"

// channelAffordances are one viewer's per-channel verdicts the client uses to
// pre-disable controls; each is one predicate's verdict, so none can drift from
// the enforced rule.
type channelAffordances struct {
	CanSend          bool // permissions.CanSendMessage
	CanModerateVoice bool // permissions.AuthorizeVoiceModerator
	CanMoveVoice     bool // permissions.AuthorizeVoiceMover
	CanDeleteOthers  bool // permissions.CanDeleteMessage as a moderation action
	CanPin           bool // permissions.CanPinMessage
	CanReact         bool // permissions.CanAddReaction
	CanAttach        bool // permissions.CanAttachFiles
	CanBypassSlow    bool // permissions.CanBypassSlowMode
}

// affordancesFor is the only place the eight predicates are asked; the zero subject
// yields all false.
func affordancesFor(sub permissions.Subject) channelAffordances {
	asMod, delErr := permissions.CanDeleteMessage(sub, false)
	return channelAffordances{
		CanSend:          permissions.CanSendMessage(sub) == nil,
		CanModerateVoice: permissions.AuthorizeVoiceModerator(sub) == nil,
		CanMoveVoice:     permissions.AuthorizeVoiceMover(sub) == nil,
		CanDeleteOthers:  delErr == nil && asMod,
		CanPin:           permissions.CanPinMessage(sub) == nil,
		CanReact:         permissions.CanAddReaction(sub) == nil,
		CanAttach:        permissions.CanAttachFiles(sub) == nil,
		CanBypassSlow:    permissions.CanBypassSlowMode(sub) == nil,
	}
}

func (a channelAffordances) spreadInto(entry map[string]any) {
	entry["can_send"] = a.CanSend
	entry["can_moderate_voice"] = a.CanModerateVoice
	entry["can_move_voice"] = a.CanMoveVoice
	entry["can_delete_others"] = a.CanDeleteOthers
	entry["can_pin"] = a.CanPin
	entry["can_react"] = a.CanReact
	entry["can_attach"] = a.CanAttach
	entry["can_bypass_slow_mode"] = a.CanBypassSlow
}
