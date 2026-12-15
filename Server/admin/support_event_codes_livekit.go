package admin

// support_event_codes_livekit.go — the event codes for the LiveKit client's own
// log lines. Split out of support_event_codes.go so that file stays under the
// file-size limit; merged into the same table at init so the canary test and
// supportEvents see one map.

import "maps"

func init() {
	maps.Copy(supportEventCodes, map[string]string{ //nolint:gosec // G101: false positive — log messages and event codes, not credentials
		"livekit: livekit-server is older than 1.14.0 or its version is unknown, leaving out the options it would refuse": "livekit_server_older_than_options",
		"livekit proxy: backend dial failed":                                                                           "livekit_proxy_backend_dial_failed",
		"livekit proxy: frontend accept failed":                                                                        "livekit_proxy_frontend_accept_failed",
		"livekit proxy: origin rejected":                                                                               "livekit_proxy_origin_rejected",
		"livekit webhook: GetVoiceState failed, skipping rogue-participant check":                                      "livekit_webhook_getvoicestate_failed",
		"livekit webhook: LeaveVoiceChannel exhausted retries":                                                         "livekit_webhook_leavevoicechannel_exhausted_retries",
		"livekit webhook: failed to reconcile participant permissions":                                                 "livekit_webhook_reconcile_participant_permissions_failed",
		"livekit webhook: failed to remove rogue participant":                                                          "livekit_webhook_remove_rogue_participant_failed",
		"livekit webhook: failed to remove stale participant":                                                          "livekit_webhook_remove_stale_participant_failed",
		"livekit webhook: missing Authorization header":                                                                "livekit_webhook_missing_authorization_header",
		"livekit webhook: participant_joined bad identity":                                                             "livekit_webhook_participant_joined_bad_identity",
		"livekit webhook: participant_joined bad room":                                                                 "livekit_webhook_participant_joined_bad_room",
		"livekit webhook: participant_left presence check failed, tearing down":                                        "livekit_webhook_participant_left_presence_check_failed",
		"livekit webhook: participant_left bad identity":                                                               "livekit_webhook_participant_left_bad_identity",
		"livekit webhook: participant_left bad room":                                                                   "livekit_webhook_participant_left_bad_room",
		"livekit webhook: rogue participant_joined — no matching voice state, removing":                                "livekit_webhook_rogue_participant_joined",
		"livekit webhook: stale join token on participant_joined, removing":                                            "livekit_webhook_stale_join_token",
		"livekit webhook: verification failed":                                                                         "livekit_webhook_verification_failed",
		"livekit: auto-download failed — voice stays offline until livekit-server is available":                        "livekit_download_failed",
		"livekit: companion may outlive this process if it exits without shutting down":                                "livekit_companion_may_outlive_this_process",
		"livekit: ensure the keys entry in your livekit.yaml matches voice.livekit_api_key / voice.livekit_api_secret": "livekit_keys_mismatch_hint",
		"livekit: process exited unexpectedly":                                                                         "livekit_process_exited",
		"livekit: retrying download":                                                                                   "livekit_retrying_download",
		"livekit: too many rapid failures, retrying every 10 minutes":                                                  "livekit_restart_exhausted",
		"livekit: restart requested by an admin":                                                                       "livekit_restart_requested",
		"livekit: trying again after giving up":                                                                        "livekit_slow_retry",
		"livekit: media server refused the token cutoff, removing without it":                                          "livekit_revoke_cutoff_refused",
		"livekit companion output":                                                                                     "livekit_companion_log",
	})
}
