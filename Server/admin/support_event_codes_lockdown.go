package admin

// support_event_codes_lockdown.go — the event codes for the lockdown and the
// join alarm, merged into the same table at init.

import "maps"

func init() {
	maps.Copy(supportEventCodes, map[string]string{
		"join alarm raised":                                                         "join_alarm_raised",
		"join alarm: reading a setting failed":                                      "join_alarm_setting_read_failed",
		"join alarm: automatic lockdown failed":                                     "join_alarm_auto_lockdown_failed",
		"registration policy: reading lockdown failed":                              "registration_lockdown_read_failed",
		"lockdown_until holds an unknown value; treating the server as locked down": "lockdown_until_unknown_value",
		"PushDispatcher.SendJoinAlarm ListModeratorIDs":                             "pushdispatcher_sendjoinalarm_listmoderatorids",
	})
}
