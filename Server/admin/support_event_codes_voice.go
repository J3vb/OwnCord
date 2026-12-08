package admin

// support_event_codes_voice.go — the event codes for the voice-join handler
// the voice reconciler and the removed-identity watch.
// Split out of support_event_codes.go so that file stays under the file-size
// limit; merged into the same table at init so the canary test and
// supportEvents see one map.

import "maps"

func init() {
	maps.Copy(supportEventCodes, map[string]string{ //nolint:gosec // G101: false positive — log messages and event codes, not credentials
		"handleVoiceJoin: LiveKit process not running":                                                    "handlevoicejoin_livekit_process_not_running",
		"handleVoiceJoin: external LiveKit unreachable":                                                   "handlevoicejoin_external_livekit_unreachable",
		"handleVoiceJoin: could not verify voice state cleared":                                           "handlevoicejoin_could_not_verify_voice_state",
		"handleVoiceJoin: nil user on client":                                                             "handlevoicejoin_nil_user_on_client",
		"handleVoiceJoin: stale voice state persists after leave, aborting switch":                        "handlevoicejoin_stale_voice_state_persists_after_leave",
		"voice permission reconciliation deferred to the sweep":                                           "voice_permission_reconciliation_deferred",
		"voice reconcile: ListRooms failed, checking rooms with rows only":                                "voice_reconcile_listrooms_failed",
		"voice removed watch: ListParticipants failed, retrying next tick":                                "voice_removed_watch_listparticipants_failed",
		"voice resume check: ListParticipants failed, retrying next tick":                                 "voice_resume_check_listparticipants_failed",
		"voice removed watch: reading voice state failed, retrying next tick":                             "voice_removed_watch_read_voice_state_failed",
		"ws voiceModTarget owner movable setting":                                                         "ws_voicemodtarget_owner_movable_setting",
		"ws voice_join: channel password grant lookup failed, denying":                                    "ws_voice_join_password_grant_lookup_failed",
		"ws voice_join: channel password lookup failed, denying":                                          "ws_voice_join_password_lookup_failed",
		"ws voice_join: storing the channel password grant failed, denying":                               "ws_voice_join_password_grant_store_failed",
		"ws voice_join: channel password attempts rate limited":                                           "ws_voice_join_password_rate_limited",
		"ws voice_join: wrong channel password":                                                           "ws_voice_join_password_wrong",
		"ws voice_join: channel password changed during the join":                                         "ws_voice_join_password_changed_during_join",
		"ws voice_mod_move: granting the destination password failed":                                     "ws_voice_mod_move_password_grant_failed",
		"voice afk: granting the AFK channel password failed, member removed from voice instead of moved": "voice_afk_password_grant_failed",
		"voice room sweep: list failed":                                                                   "voice_room_sweep_list_failed",
		"voice room sweep: count failed":                                                                  "voice_room_sweep_count_failed",
		"voice room sweep: delete failed":                                                                 "voice_room_sweep_delete_failed",
		"ws voice_join: opening a voice room failed":                                                      "ws_voice_join_open_room_failed",
		"voice afk: sweep read failed":                                                                    "voice_afk_sweep_read_failed",
		"voice move: could not read the moderator flags, move refused":                                    "voice_move_mod_flags_read_failed",
		"voice switch: could not read the moderator flags, switch refused":                                "voice_switch_mod_flags_read_failed",
		"voice call move: could not read the moderator flags, move refused":                               "voice_call_move_mod_flags_read_failed",
		"voice call move: removing the kept row failed":                                                   "voice_call_move_kept_row_delete_failed",
		"voice removed watch: removing participant failed, retrying next tick":                            "voice_removed_watch_remove_participant_failed",
		"hub: evicting oldest connection over the per-user cap":                                           "hub_evicting_oldest_connection_over_cap",
		"handleVoiceJoin: could not verify voice state cleared after move":                                "handlevoicejoin_could_not_verify_voice_state_after_move",
		"handleVoiceJoin: stale voice state persists after move, aborting join":                           "handlevoicejoin_stale_voice_state_persists_after_move",
		"ws auth: identity_public_key ignored, not a string":                                              "ws_auth_identity_key_ignored_not_string",
		"ws auth: identity_public_key ignored, invalid":                                                   "ws_auth_identity_key_ignored_invalid",
		"ws auth: recording the session identity key failed":                                              "ws_auth_record_session_identity_key_failed",
		"ws voice_e2ee_announce: identity_public_key ignored, not a string":                               "ws_voice_e2ee_announce_identity_key_ignored_not_string",
		"ws voice_e2ee_announce: identity_public_key ignored, invalid":                                    "ws_voice_e2ee_announce_identity_key_ignored_invalid",
		"lkstats: LiveKit stats page not reachable":                                                       "lkstats_livekit_stats_not_reachable",
		"lkstats: LiveKit stats page has no LiveKit metrics":                                              "lkstats_livekit_stats_not_set_up",
		"lkstats: built-in LiveKit has no running process":                                                "lkstats_builtin_livekit_not_running",
		"config: voice.livekit_metrics_url is not an http(s) URL":                                         "config_livekit_metrics_url_invalid",
		"livekit stats sampler did not stop before the close budget ran out":                              "livekit_stats_sampler_stop_timeout",
		"evictUserVoiceIfDisallowed: permission check failed, skipping":                                   "evictuservoiceifdisallowed_permission_check_failed",
		"evictUserVoiceIfDisallowed: evicted participant who may no longer stay in channel":               "evictuservoiceifdisallowed_evicted_participant",
		"evictUserVoiceIfDisallowed: evicted parked participant who may no longer stay in channel":        "evictuservoiceifdisallowed_evicted_parked_participant",
		"ws fresh connect: voice permission lookup failed, keeping state":                                 "ws_fresh_connect_voice_permission_lookup_failed",
		"ws: DM voice audience read failed, narrowing to the subject":                                     "ws_dm_voice_audience_read_failed",
		"ws handleVoiceJoin: channel re-read failed, join rolled back":                                    "ws_handlevoicejoin_channel_re_read_failed",
		"ws refuseVideoPublish subject":                                                                   "ws_refusevideopublish_subject",
	})
}
