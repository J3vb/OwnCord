package ws

import (
	"encoding/json"
	"fmt"
)

// The sidebar pin command and the frames the server answers and announces.

// SidebarPinCmd represents a sidebar_pin message: pin (Pinned true) or unpin a channel or DM.
type SidebarPinCmd struct {
	userID    int64
	ChannelID int64
	Pinned    bool
}

func (c SidebarPinCmd) Type() string  { return MsgTypeSidebarPin }
func (c SidebarPinCmd) UserID() int64 { return c.userID }

func parseSidebarPin(userID int64, _ string, raw json.RawMessage) (Command, error) {
	var p struct {
		ChannelID json.Number `json:"channel_id"`
		Pinned    *bool       `json:"pinned"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, fmt.Errorf("invalid sidebar_pin payload: %w", err)
	}
	id, err := positiveID(p.ChannelID, "channel_id")
	if err != nil {
		return nil, err
	}
	if p.Pinned == nil {
		return nil, fmt.Errorf("pinned is required")
	}
	return SidebarPinCmd{userID: userID, ChannelID: id, Pinned: *p.Pinned}, nil
}

// buildSidebarPinOK answers the request and carries the whole list and rev as well, so the requesting socket
// is current even if the sidebar_pins_update frame is lost.
func buildSidebarPinOK(requestID string, channelID int64, pinned bool, channelIDs []int64, rev int64) []byte {
	if channelIDs == nil {
		channelIDs = []int64{}
	}
	return buildJSON(wsMsg{Type: MsgTypeSidebarPinOK, ID: requestID, Payload: struct {
		ChannelID  int64   `json:"channel_id"`
		Pinned     bool    `json:"pinned"`
		ChannelIDs []int64 `json:"channel_ids"`
		Rev        int64   `json:"rev"`
	}{channelID, pinned, channelIDs, rev}})
}

// buildSidebarPinsUpdate is the whole pin list after a change; channel_ids is always an array.
func buildSidebarPinsUpdate(channelIDs []int64, rev int64) []byte {
	if channelIDs == nil {
		channelIDs = []int64{}
	}
	return buildJSON(wsMsg{Type: MsgTypeSidebarPinsUpdate, Payload: struct {
		ChannelIDs []int64 `json:"channel_ids"`
		Rev        int64   `json:"rev"`
	}{channelIDs, rev}})
}
