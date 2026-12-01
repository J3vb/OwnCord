import { defineCatalog } from "./format";

/** The People roster in Command Deck on a desktop (features/people-home/peopleRoster.ts).
 *  Its own catalog so the strings load with the roster's chunk, not the shell's. */
export const peopleRosterText = defineCatalog("peopleRoster", {
  "tab.voice": "In voice",
  "tab.playing": "Playing",
  "col.name": "Name",
  "col.status": "Status",
  "col.activity": "Activity",
  "col.voice": "Voice",
  "group.online": "Online — {count}",
  "group.idle": "Away — {count}",
  "group.dnd": "Do not disturb — {count}",
  "group.offline": "Offline — {count}",
  "empty.voice": "No one is in a voice room right now.",
  "empty.playing": "No one is playing a game right now.",
  call: "Call {name}",
  join: "Join",
  "join.label": "Join {channel}",
  muted: "muted",
});
