package admin

import (
	"github.com/J3vb/OwnCord/Server/service"
	"github.com/J3vb/OwnCord/Server/ws"
)

// OC-0058: handlePatchUser reaches BroadcastMemberUnban through a type
// assertion, which fails silently if *ws.Hub ever loses (or never had) the
// method. This compile-time check turns that silent miss into a build error.
// In-package (not admin_test) so it can see the unexported interface; a test
// file so production admin still depends only on HubBroadcaster.
var _ memberUnbanBroadcaster = (*ws.Hub)(nil)

// The same shape of check for the support-health counters: collectSupportHealth
// reads every field through an assertion on the unexported interface, so a
// renamed hub method would leave the health panel reporting no voice sessions,
// drops or backpressure and nothing would fail.
var _ supportHubMetrics = (*ws.Hub)(nil)

// And for the disconnect capability the service layer asserts: api and service
// each declare their own copy, so this pins the production hub to one of them
// from a package that may import both.
var _ service.SessionDisconnector = (*ws.Hub)(nil)

// OC-0486: AppealService reaches BroadcastMemberUnban through the same kind of
// optional capability, wired in wireAuth. A renamed or removed hub method
// would otherwise leave an overturned ban broadcasting nothing at runtime.
var _ service.AppealUnbanBroadcaster = (*ws.Hub)(nil)

// handlePatchSettings reaches BroadcastUploadPolicy through a type assertion;
// without this a renamed hub method would leave saved file-type lists
// reaching clients only on reconnect, and nothing would fail.
var _ uploadPolicyBroadcaster = (*ws.Hub)(nil)

// handlePatchSettings reaches ApplyGameActivityPolicy the same way; a renamed
// hub method would leave a switched-off game activity showing on open clients.
var _ gameActivityPolicyApplier = (*ws.Hub)(nil)

// The server default notification level reaches the hub the same way.
var _ notificationDefaultApplier = (*ws.Hub)(nil)

// The voice text chat switch reaches the hub the same way; a renamed hub method would leave open clients
// showing a chat the admin turned off.
var _ voiceTextChatApplier = (*ws.Hub)(nil)

// The video cap reaches the hub the same way.
var _ videoBitrateCapApplier = (*ws.Hub)(nil)

// handlePatchSettings and handleSetup reach ExpireSettingsCache the same way; a
// renamed hub method would leave a new server name unseen at sign-in until the
// settings cache aged out.
var _ settingsCacheExpirer = (*ws.Hub)(nil)
