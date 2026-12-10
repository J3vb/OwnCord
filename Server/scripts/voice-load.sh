#!/usr/bin/env bash
# voice-load.sh — the 25-participant voice capacity harness (B6-9, workstream 14).
#
# BPR-030 promises 25 concurrent voice participants "backed by published
# measurements on stated hardware". k6 has no WebRTC stack, so the SFU half of
# that number comes from LiveKit's own `lk load-test` driven against the
# livekit-server OwnCord itself manages, while k6 drives the OwnCord
# join/leave/token path in the same run (scripts/k6/ws-load.js,
# voice_join_time). Neither half measures the other; docs/capacity.md says so.
#
# Usage:
#   LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... ./voice-load.sh
#   ./voice-load.sh --selftest    # parser assertions only; no SFU, no lk needed
#
# Environment:
#   LIVEKIT_URL      LiveKit HTTP/WS base            (default http://127.0.0.1:7880)
#   LIVEKIT_API_KEY  must match config.yaml voice.livekit_api_key
#   LIVEKIT_API_SECRET   ... and voice.livekit_api_secret
#   PUBLISHERS       audio publishers per room       (default 25)
#   VIDEO_PUBLISHERS video publishers per room       (default 0)
#   SUBSCRIBERS      subscribers per room            (default 25)
#   ROOMS            rooms run at once, each with the counts above (default 1)
#   LAYOUT           lk subscriber layout            (default 5x5; see below)
#   PROBE            path to a built cmd/voiceprobe; when set, it measures the
#                    relay delay in room 1 during the steady window
#   GEN_CPUS         the CPU list the generators (lk, the probe, k6) are
#                    pinned to (default 2,3), for the generator-limited mark
#   DURATION         steady-state duration           (default 60s)
#   LOSS_BUDGET      max packet loss percent, inclusive (default 1)
#   LIVEKIT_VERSION  SFU version recorded in the report (default 1.13.11)
#   REPORT           output path                     (default reports/voice-load.txt)
#
# WHY --layout 5x5 IS NOT OPTIONAL. `lk load-test` defaults to
# `--layout speaker`, and a simulated subscriber on that layout subscribes to
# roughly SIX tracks however many are published. A 25-publisher/25-subscriber
# room then reports "150/625" tracks at 0% packet loss, no errors and exit
# status 0 — a green run carrying under a quarter of the fan-out it claims to
# measure. Measured 2026-09-12 with lk 2.18.6 against livekit-server 1.13.5:
# `--layout speaker` gave 150/625 at 2.9mbps, `--layout 5x5` gave 625/625 at
# 12.0mbps. 5x5 is the smallest offered layout that covers 25 subscriptions.
# LAYOUT=speaker is only for a screen-share watcher run: there the point IS
# the full-quality layer of one video, and the publisher counts stay inside
# the ~6 participants that layout subscribes to, which the track assertion
# checks.
#
# RESOURCES. While lk runs, a sampler reads the CPU and memory of
# livekit-server and chatserver from /proc every 2 s, and the report gives
# their average and peak over the steady window only, so the connect ramp
# does not dilute them. The generator figure is the busy time of the
# GEN_CPUS cores themselves (/proc/stat), so k6 and the sampler sharing them
# count too. A steady window in which those cores averaged 90% or more busy
# is marked GENERATOR-LIMITED: its numbers say what the generator could
# offer, not what the server can carry (the scale profile's rule,
# docs/capacity.md). The relay probe runs on those cores as well, so a
# generator-limited row's delay figures are not the SFU's either.
#
# WHY THE OUTPUT IS PARSED AT ALL. `lk load-test` exits 0 whatever its tables
# say: a clean run, a fully lossy room and a room nobody subscribed to are all
# exit 0. An unparsed report is a green run that proves nothing — the
# bench-baseline.sh lesson, "a silently shorter baseline is worse than no
# baseline". So the Total row is read and asserted, and the tables are kept
# verbatim in the report because they are the published evidence.
set -euo pipefail

# The cell separator in lk's table output is U+2502 BOX DRAWINGS LIGHT
# VERTICAL. Built from its code point rather than pasted so this file stays
# ASCII and the byte is named instead of invisible.
SEP=$'│'

PUBLISHERS="${PUBLISHERS:-25}"
VIDEO_PUBLISHERS="${VIDEO_PUBLISHERS:-0}"
SUBSCRIBERS="${SUBSCRIBERS:-25}"
ROOMS="${ROOMS:-1}"
LAYOUT="${LAYOUT:-5x5}"
PROBE="${PROBE:-}"
GEN_CPUS="${GEN_CPUS:-2,3}"
DURATION="${DURATION:-60s}"
LOSS_BUDGET="${LOSS_BUDGET:-1}"
LIVEKIT_VERSION="${LIVEKIT_VERSION:-1.13.11}" # ws.DefaultLiveKitVersion
LIVEKIT_URL="${LIVEKIT_URL:-http://127.0.0.1:7880}"
REPORT="${REPORT:-reports/voice-load.txt}"
ROOM="${ROOM:-capacity-$(date +%s)}"

fail() {
	echo "::error::voice-load: $*" >&2
	exit 1
}

# parse_total <file> — prints "<tracks_got> <tracks_want> <loss_pct> <errors>"
# from the Subscriber summaries table's Total row. Exit 3 when that row is
# absent, which is itself a failure: a run that produced no summary measured
# nothing.
#
# Column positions come from lk 2.18.6's table
# ("Tester | Tracks | Bitrate | Total Pkt. Loss | Error"); a leading separator
# makes field 1 empty, so Tester is field 2. Loss reads the parenthesised
# percent, because the absolute count ahead of it scales with run length.
parse_total() {
	sed -n '/^Subscriber summaries:/,$p' "$1" |
		sed "s/${SEP}/|/g" |
		awk -F'|' '
			$2 ~ /^[[:space:]]*Total[[:space:]]*$/ {
				tracks = $3; gsub(/[[:space:]]/, "", tracks)
				if (split(tracks, t, "/") != 2) { exit 4 }
				loss = $5; sub(/.*\(/, "", loss); sub(/%\).*/, "", loss)
				gsub(/[[:space:]]/, "", loss)
				errs = $6; gsub(/[[:space:]]/, "", errs)
				found = 1
				print t[1], t[2], loss, errs
				exit 0
			}
			END { if (!found) exit 3 }
		'
}

# assert_total <report> <expected_tracks> [extra] — the four assertions that
# give the run teeth. Every one of them passes on a broken room if left out.
# extra is how many more tracks than lk asked for must arrive: lk's own
# expectation leaves the probe's track out, while its subscribers do receive
# it.
assert_total() {
	local report=$1 want_tracks=$2 extra=${3:-0} line got want loss errs
	if ! line=$(parse_total "$report"); then
		fail "no Total row in the subscriber summary — the run produced no measurement"
	fi
	read -r got want loss errs <<<"$line"

	# 1. The fan-out actually happened. This is the --layout trap above: a
	#    short subscription count is the difference between measuring 625
	#    streams and measuring 150 of them.
	[ "$want" = "$want_tracks" ] ||
		fail "expected $want_tracks subscribed tracks, table says $want — check --layout and the publisher count"
	[ "$got" = "$((want + extra))" ] ||
		fail "$got tracks were received where $want + $extra were expected — the SFU did not carry the load it was asked to"

	# 2. No subscriber errored. The Total row's Error column is a count.
	[ "$errs" = "0" ] ||
		fail "$errs subscriber error(s) — see $report"

	# 3. Loss within budget. awk, not [ -gt ]: the percent is a float.
	awk -v l="$loss" -v b="$LOSS_BUDGET" 'BEGIN { exit !(l <= b) }' ||
		fail "packet loss ${loss}% exceeds the ${LOSS_BUDGET}% budget"

	echo "voice-load: ${got}/${want} tracks, ${loss}% loss, ${errs} errors — within budget"
}

# assert_rooms <dir> <rooms> <expected_tracks_per_room> <room1_extra> — every
# room's report is asserted on its own. A summed total would let one empty
# room hide behind nineteen full ones. room1_extra is the probe's track: every
# lk subscriber in room 1 subscribes to it too, so room 1 must show exactly
# that many more, never "at least" — a talker that failed to publish would
# otherwise be hidden by the probe's track.
assert_rooms() {
	local dir=$1 rooms=$2 want=$3 extra=$4 i
	for i in $(seq 1 "$rooms"); do
		[ -f "$dir/room-$i.txt" ] || fail "room $i left no report"
		echo "room $i:"
		if [ "$i" -eq 1 ]; then
			assert_total "$dir/room-$i.txt" "$want" "$extra"
		else
			assert_total "$dir/room-$i.txt" "$want"
		fi
	done
}

# ticks_of <pid...> — utime+stime summed over the live pids, in clock ticks.
ticks_of() {
	local pid sum=0 t
	for pid in "$@"; do
		t=$(awk '{ print $14 + $15 }' "/proc/$pid/stat" 2>/dev/null) || continue
		sum=$((sum + t))
	done
	echo "$sum"
}

# rss_kb_of <pid...> — resident memory summed over the live pids.
rss_kb_of() {
	local pid sum=0 r
	for pid in "$@"; do
		r=$(awk '/^VmRSS:/ { print $2 }' "/proc/$pid/status" 2>/dev/null) || continue
		sum=$((sum + ${r:-0}))
	done
	echo "$sum"
}

# busy_ticks_of_cpus <list> — non-idle jiffies summed over the listed cores
# (user nice system irq softirq steal; idle and iowait left out).
busy_ticks_of_cpus() {
	awk -v list="$1" '
		BEGIN { n = split(list, c, ","); for (i = 1; i <= n; i++) want["cpu" c[i]] = 1 }
		$1 in want { t += $2 + $3 + $4 + $7 + $8 + $9 }
		END { print t + 0 }
	' /proc/stat
}

# sample_loop <out> <stop-flag> — one line every 2 s until the flag exists:
# "<t_s> <sfu_ticks> <sfu_rss_kb> <own_ticks> <own_rss_kb> <gen_busy_ticks>"
# t_s is seconds since the loop started, to the millisecond, so an interval
# is its real length and not a whole-second rounding of it. pgrep runs every
# sample because a restarted process gets a new pid.
sample_loop() {
	local out=$1 flag=$2 t0=$EPOCHREALTIME
	while [ ! -f "$flag" ]; do
		# shellcheck disable=SC2046 # one pid per word is the point
		printf '%s %s %s %s %s %s\n' "$(awk -v a="$EPOCHREALTIME" -v b="$t0" 'BEGIN { printf "%.3f", a - b }')" \
			"$(ticks_of $(pgrep -x livekit-server))" "$(rss_kb_of $(pgrep -x livekit-server))" \
			"$(ticks_of $(pgrep -x chatserver))" "$(rss_kb_of $(pgrep -x chatserver))" \
			"$(busy_ticks_of_cpus "$GEN_CPUS")" >>"$out"
		sleep 2
	done
}

# steady_stats <samples> <from_s> <to_s> <hz> — average and
# peak cores and peak memory over samples with from_s < t <= to_s. A counter
# that went DOWN between samples (a generator process exited) contributes no
# interval rather than a negative one.
steady_stats() {
	awk -v from="$2" -v to="$3" -v hz="$4" '
		function rate(cur, prev, dt) { return (cur >= prev) ? (cur - prev) / hz / dt : -1 }
		function acc(k, v) { if (v < 0) return; sum[k] += v; n[k]++; if (v > peak[k]) peak[k] = v }
		{
			if (seen && $1 > from && $1 <= to) {
				dt = $1 - pt
				if (dt > 0) { acc("sfu", rate($2, ps, dt)); acc("own", rate($4, po, dt)); acc("gen", rate($6, pg, dt)) }
				if ($3 / 1024 > rs) rs = $3 / 1024
				if ($5 / 1024 > ro) ro = $5 / 1024
			}
			seen = 1; pt = $1; ps = $2; po = $4; pg = $6
		}
		function avg(k) { return n[k] ? sum[k] / n[k] : 0 }
		END {
			printf "sfu_cores_avg=%.2f sfu_cores_peak=%.2f sfu_rss_peak_mb=%d owncord_cores_avg=%.2f owncord_cores_peak=%.2f owncord_rss_peak_mb=%d gen_cpus_busy_avg=%.2f gen_cpus_busy_peak=%.2f",
				avg("sfu"), peak["sfu"], rs, avg("own"), peak["own"], ro, avg("gen"), peak["gen"]
		}
	' "$1"
}

# fixture <tracks> <loss> <errors> — a trimmed copy of real lk 2.18.6 output,
# rebuilt through $SEP so the separator normalisation is exercised too.
fixture() {
	printf 'Subscriber summaries:\n'
	printf '%s Tester %s Tracks %s Bitrate %s Total Pkt. Loss %s Error %s\n' \
		"$SEP" "$SEP" "$SEP" "$SEP" "$SEP" "$SEP"
	printf '%s Total  %s %s %s 12.0mbps %s %s %s %s %s\n' \
		"$SEP" "$SEP" "$1" "$SEP" "$SEP" "$2" "$SEP" "$3" "$SEP"
}

# rejects <report> <budget> — true when assert_total refuses the report.
#
# The subshell is load-bearing: assert_total reports through `fail`, which
# exits. Called directly, a negative case would terminate the selftest with
# the very exit it was checking for — and with its message swallowed by the
# redirect, so it would look like a silent failure. This cost one debugging
# round to notice.
rejects() {
	! (
		LOSS_BUDGET="$2" assert_total "$1" 625
	) >/dev/null 2>&1
}

# --selftest proves the assertions reject what they are meant to reject,
# without an SFU or the lk binary.
selftest() {
	local dir
	dir=$(mktemp -d)
	# shellcheck disable=SC2064 # expand dir now, not at trap time
	trap "rm -rf '$dir'" EXIT

	fixture "625/625" "0 (0%)" "0" >"$dir/clean.txt"
	fixture "150/625" "0 (0%)" "0" >"$dir/short.txt"
	fixture "625/625" "83 (1.9%)" "0" >"$dir/lossy.txt"
	fixture "625/625" "0 (0%)" "2" >"$dir/errored.txt"
	printf 'Track loading:\nnothing here\n' >"$dir/nosummary.txt"

	rejects "$dir/clean.txt" 1 &&
		fail "selftest: a clean 625/625 table was rejected"
	rejects "$dir/short.txt" 1 ||
		fail "selftest: 150/625 was accepted — the --layout trap would ship green"
	rejects "$dir/nosummary.txt" 1 ||
		fail "selftest: a report with no summary table was accepted"
	rejects "$dir/errored.txt" 1 ||
		fail "selftest: a run with 2 subscriber errors was accepted"
	rejects "$dir/lossy.txt" 0 ||
		fail "selftest: 1.9% loss was accepted against a 0% budget"
	rejects "$dir/lossy.txt" 2 &&
		fail "selftest: 1.9% loss was rejected against a 2% budget"

	fixture "650/625" "0 (0%)" "0" >"$dir/probe-room.txt"
	fixture "625/625" "0 (0%)" "0" >"$dir/probe-room-short.txt"

	# Several rooms: every room is asserted, so one room with no summary fails
	# the run instead of shrinking its total.
	mkdir -p "$dir/rooms-ok" "$dir/rooms-one-bad"
	cp "$dir/clean.txt" "$dir/rooms-ok/room-1.txt"
	cp "$dir/clean.txt" "$dir/rooms-ok/room-2.txt"
	cp "$dir/clean.txt" "$dir/rooms-one-bad/room-1.txt"
	cp "$dir/nosummary.txt" "$dir/rooms-one-bad/room-2.txt"
	(LOSS_BUDGET=1 assert_rooms "$dir/rooms-ok" 2 625 0) >/dev/null 2>&1 ||
		fail "selftest: two clean rooms were rejected"
	(LOSS_BUDGET=1 assert_rooms "$dir/rooms-one-bad" 2 625 0) >/dev/null 2>&1 &&
		fail "selftest: a room with no summary was accepted among clean ones"
	(LOSS_BUDGET=1 assert_rooms "$dir/rooms-ok" 3 625 0) >/dev/null 2>&1 &&
		fail "selftest: a missing third room report was accepted"

	# The probe's room: lk expects 25 x 25 and receives 25 x (25 + the
	# probe's track), exactly. One talker missing would read 625/625 there,
	# and must not pass.
	mkdir -p "$dir/probe-ok" "$dir/probe-short"
	cp "$dir/probe-room.txt" "$dir/probe-ok/room-1.txt"
	cp "$dir/probe-room-short.txt" "$dir/probe-short/room-1.txt"
	(LOSS_BUDGET=1 assert_rooms "$dir/probe-ok" 1 625 25) >/dev/null 2>&1 ||
		fail "selftest: room 1 with the probe's track (650/625) was rejected"
	(LOSS_BUDGET=1 assert_rooms "$dir/probe-short" 1 625 25) >/dev/null 2>&1 &&
		fail "selftest: room 1 without the probe's track (a missing talker) was accepted"

	# The steady-window statistics: ticks to cores, ramp samples left out.
	printf '%s\n' "0.000 0 1000 0 0 0" "2.000 200 1000 0 0 0" \
		"4.000 400 2000 0 0 100" "6.000 600 3000 0 0 500" >"$dir/samples.txt"
	line=$(steady_stats "$dir/samples.txt" 3 100 100)
	[ "$line" = "sfu_cores_avg=1.00 sfu_cores_peak=1.00 sfu_rss_peak_mb=2 owncord_cores_avg=0.00 owncord_cores_peak=0.00 owncord_rss_peak_mb=0 gen_cpus_busy_avg=1.25 gen_cpus_busy_peak=2.00" ] ||
		fail "selftest: steady_stats gave: $line"

	echo "voice-load: selftest passed (12 assertions)"
}

if [ "${1:-}" = "--selftest" ]; then
	selftest
	exit 0
fi

command -v lk >/dev/null 2>&1 ||
	fail "lk (LiveKit CLI) not found. Install a release from
  https://github.com/livekit/livekit-cli/releases — 'go install' needs cgo and
  portaudio headers, which a clean Windows or CI image does not have."

if [ -z "${LIVEKIT_API_KEY:-}" ] || [ -z "${LIVEKIT_API_SECRET:-}" ]; then
	fail "LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be set, and must match
  config.yaml's voice.livekit_api_key / voice.livekit_api_secret. OwnCord
  blanks the shipped dev credentials at load (config.go), which disables voice
  entirely — a run against those keys would measure nothing."
fi

# Fail fast on an SFU that is not there. Without this the run reports zero
# subscribers, which the assertions reject only after burning the whole
# duration.
probe="${LIVEKIT_URL/#ws:/http:}"
probe="${probe/#wss:/https:}"
curl -fsS -o /dev/null --max-time 10 "$probe" ||
	fail "no LiveKit at $probe — start the server (voice.auto_download_livekit
  or voice.livekit_binary) and confirm voice is enabled in its log."

mkdir -p "$(dirname "$REPORT")"
work=$(mktemp -d)
sampler=""
cleanup() {
	if [ -n "$sampler" ]; then
		kill "$sampler" 2>/dev/null || true
	fi
	rm -rf "$work"
}
trap cleanup EXIT

# Every subscriber subscribes to every publisher's track, so a room carries
# publishers x subscribers streams. That product is what a room of this size
# actually costs the SFU.
expected_tracks=$(((PUBLISHERS + VIDEO_PUBLISHERS) * SUBSCRIBERS))
# lk starts max(audio, video) publishing testers, a tester below both counts
# publishing both, then the subscribers.
per_room=$((PUBLISHERS > VIDEO_PUBLISHERS ? PUBLISHERS : VIDEO_PUBLISHERS))
per_room=$((per_room + SUBSCRIBERS))

# lk's own cap is 10 joins a second. Several rooms share it, so the whole run
# joins at about the same pace however it is split.
nps=$((10 / ROOMS))
if [ "$nps" -lt 1 ]; then
	nps=1
fi

duration_seconds=$(awk -v d="$DURATION" 'BEGIN {
	if (d ~ /m$/)      { sub(/m$/, "", d); print d * 60 }
	else if (d ~ /s$/) { sub(/s$/, "", d); print d + 0 }
	else               { print d + 0 }
}')
# lk's --duration starts once its testers are up, after the connect ramp.
# The steady window skips that ramp plus 10 s of settling and the last 5 s.
ramp_seconds=$(((per_room + nps - 1) / nps))
steady_from=$((ramp_seconds + 10))
steady_to=$((ramp_seconds + duration_seconds - 5))
if [ "$steady_to" -le "$steady_from" ]; then
	fail "DURATION=$DURATION leaves no steady window after a ${ramp_seconds}s ramp"
fi

{
	echo "# OwnCord voice capacity run"
	echo "sfu_version: $LIVEKIT_VERSION"
	echo "lk_version: $(lk --version 2>&1 | head -1)"
	echo "url: $LIVEKIT_URL"
	echo "room: $ROOM"
	echo "rooms: $ROOMS"
	echo "audio_publishers: $PUBLISHERS"
	echo "video_publishers: $VIDEO_PUBLISHERS"
	echo "subscribers: $SUBSCRIBERS"
	echo "participants_per_room: $per_room"
	echo "layout: $LAYOUT"
	echo "joins_per_second_per_room: $nps"
	echo "duration: $DURATION"
	echo "expected_tracks_per_room: $expected_tracks"
	echo "loss_budget_percent: $LOSS_BUDGET"
	echo "steady_window_s: $steady_from-$steady_to"
	echo
} >"$REPORT"

sample_loop "$work/samples.txt" "$work/.done" &
sampler=$!

started=$SECONDS
lk_pids=()
for i in $(seq 1 "$ROOMS"); do
	lk load-test \
		--url "$LIVEKIT_URL" \
		--api-key "$LIVEKIT_API_KEY" \
		--api-secret "$LIVEKIT_API_SECRET" \
		--room "$ROOM-$i" \
		--audio-publishers "$PUBLISHERS" \
		--video-publishers "$VIDEO_PUBLISHERS" \
		--subscribers "$SUBSCRIBERS" \
		--layout "$LAYOUT" \
		--num-per-second "$nps" \
		--duration "$DURATION" >"$work/room-$i.txt" 2>&1 &
	lk_pids+=($!)
done

# The probe joins room 1 as one more talker and one more listener once the
# room is up, and sends for the steady window.
probe_line=""
probe_rc=0
if [ -n "$PROBE" ]; then
	sleep "$steady_from"
	probe_url="${LIVEKIT_URL/#http:/ws:}"
	probe_url="${probe_url/#https:/wss:}"
	probe_line=$("$PROBE" -url "$probe_url" -room "$ROOM-1" \
		-duration "$((steady_to - steady_from - 5))s" 2>"$work/probe.err") || probe_rc=$?
	if [ "$probe_rc" -ne 0 ]; then
		# The SDK logs to stderr too; the probe's own reason is its last
		# "voiceprobe:" line.
		probe_line="voiceprobe: failed ($(grep '^voiceprobe:' "$work/probe.err" | tail -1 || tail -1 "$work/probe.err"))"
	fi
fi

lk_rc=0
for pid in "${lk_pids[@]}"; do
	wait "$pid" || lk_rc=1
done
elapsed=$((SECONDS - started))
touch "$work/.done"
wait "$sampler" || true
sampler=""

for i in $(seq 1 "$ROOMS"); do
	if [ "$i" -eq 1 ]; then
		tee -a "$REPORT" <"$work/room-$i.txt"
	fi
	cp "$work/room-$i.txt" "$(dirname "$REPORT")/voice-load-room-$i.txt"
done
cp "$work/samples.txt" "$(dirname "$REPORT")/voice-load-samples.txt"

# Wall clock minus the steady-state duration: the cohort's connect and
# teardown cost. NOT a percentile and NOT per-participant — lk publishes no
# per-participant join latency at all. docs/capacity.md reports the OwnCord
# half of the voice-join budget (voice_join -> voice_token, measured by k6) as
# the percentile, and this figure as context. Clamped: SECONDS has one-second
# granularity and lk's teardown runs after the duration, so a short run can
# produce a negative remainder.
connect_wall=$((elapsed - duration_seconds))
if [ "$connect_wall" -lt 0 ]; then
	connect_wall=0
fi

stats=$(steady_stats "$work/samples.txt" "$steady_from" "$steady_to" "$(getconf CLK_TCK)")
gen_avg=$(printf '%s\n' "$stats" | sed -n 's/.*gen_cpus_busy_avg=\([0-9.]*\).*/\1/p')
gen_cores=$(printf '%s\n' "$GEN_CPUS" | awk -F, '{ print NF }')
generator_limited=no
if awk -v g="$gen_avg" -v c="$gen_cores" 'BEGIN { exit !(g >= 0.9 * c) }'; then
	generator_limited=yes
fi
# lk's Total row bitrate per room, summed: what lk's subscribers received.
# Each subscription is averaged over its own lifetime, so this is not a
# steady-window figure, and room 1's includes the probe's track.
lk_received_mbps=$(for i in $(seq 1 "$ROOMS"); do
	sed -n '/^Subscriber summaries:/,$p' "$work/room-$i.txt" | sed "s/${SEP}/|/g" |
		awk -F'|' '$2 ~ /^[[:space:]]*Total[[:space:]]*$/ { print $4 }'
done | awk '{
	v = $1; u = v; sub(/[a-z]+$/, "", v); sub(/^[0-9.]+/, "", u)
	if (u == "kbps") v /= 1000; else if (u == "gbps") v *= 1000; else if (u == "bps") v /= 1e6
	t += v
} END { printf "%.1f", t }')

{
	echo
	echo "wall_seconds: $elapsed"
	echo "connect_teardown_wall_seconds: $connect_wall  # ramp-inclusive, not a percentile"
	echo "lk_received_mbps_total: $lk_received_mbps"
	echo "steady: $stats"
	echo "generator_limited: $generator_limited"
	if [ -n "$probe_line" ]; then
		echo "probe: $probe_line"
	fi
} | tee -a "$REPORT"

if [ "$generator_limited" = yes ]; then
	echo "::warning::voice-load: the generator CPUs ($GEN_CPUS) averaged $gen_avg of $gen_cores busy in the steady window — GENERATOR-LIMITED, publish it as such"
fi
# A sampler that found no SFU measured nothing, whatever lk says.
sfu_rss=$(printf '%s\n' "$stats" | sed -n 's/.*sfu_rss_peak_mb=\([0-9]*\).*/\1/p')
if [ "${sfu_rss:-0}" -eq 0 ]; then
	fail "no livekit-server process was sampled — the CPU and memory figures are empty"
fi
if [ "$probe_rc" -ne 0 ]; then
	fail "the relay probe did not measure: $probe_line"
fi
if [ "$lk_rc" -ne 0 ]; then
	fail "an lk load-test process exited non-zero — see $(dirname "$REPORT")/voice-load-room-*.txt"
fi
probe_extra=0
if [ -n "$PROBE" ]; then
	probe_extra=$SUBSCRIBERS
fi
assert_rooms "$work" "$ROOMS" "$expected_tracks" "$probe_extra"
echo "voice-load: report written to $REPORT"
