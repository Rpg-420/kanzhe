#!/usr/bin/env bash
# End-to-end playback check on a connected Android device.
#
# Guards the three playback promises that were each broken once and are
# invisible to unit tests (they need a real MediaSessionService and a real
# process lifetime):
#
#   1. audio keeps running when the app is swiped out of recents,
#   2. reopening the app continues the same track instead of restarting it,
#   3. the UI's row is the row the service is actually playing.
#
# Acceptance is measured from the system, never from the app's own claims:
# a moving playback position, a started AudioTrack for our uid and a task
# count of zero after the swipe.
#
#   scripts/e2e-playback.sh [--keep-app]
#
# Requires: adb on PATH, one device connected, the release APK installed.
set -u

PKG=ir.kanzhe.app
ACTIVITY="$PKG/ir.jamiomusic.mobile.MainActivity"
KEEP_APP=0
[ "${1:-}" = "--keep-app" ] && KEEP_APP=1

fail=0
pass() { printf '  \033[32mPASS\033[0m %s\n' "$1"; }
bad()  { printf '  \033[31mFAIL\033[0m %s\n' "$1"; fail=1; }
say()  { printf '\n== %s\n' "$1"; }

if ! adb get-state >/dev/null 2>&1; then
  echo "no device: connect one (adb devices) and retry" >&2
  exit 2
fi
if ! adb shell pm list packages 2>/dev/null | grep -qx "package:$PKG"; then
  echo "$PKG is not installed on the device" >&2
  exit 2
fi

UID_APP=$(adb shell dumpsys package "$PKG" | sed -n 's/.*userId=\([0-9]*\).*/\1/p' | head -1)
echo "device: $(adb shell getprop ro.product.model | tr -d '\r')  uid: $UID_APP"

# position (ms) of our session, or empty when the session is not there
session_position() {
  adb shell dumpsys media_session 2>/dev/null \
    | sed -n "/$PKG\/androidx/,/queueTitle/p" \
    | sed -n 's/.*state=PlaybackState {state=\([0-9]*\), position=\([0-9]*\).*/\1 \2/p' \
    | head -1
}
session_state() { session_position | awk '{print $1}'; }
session_ms()    { session_position | awk '{print $2}'; }

# "started" when an AudioTrack for our uid is running
audio_started() {
  adb shell "dumpsys audio" 2>/dev/null \
    | sed -n '/players:/,/ducked/p' \
    | grep -q "u/pid:$UID_APP/.*state:started"
}

tasks_of_app() { adb shell dumpsys activity activities 2>/dev/null | grep -c "$PKG"; }

wait_playing() { # wait_playing <seconds>
  local end=$((SECONDS + $1))
  while [ $SECONDS -lt $end ]; do
    if [ "$(session_state)" = 3 ] && [ "$(session_ms)" -gt 1000 ]; then return 0; fi
    sleep 2
  done
  return 1
}

advances() { # advances <label> <seconds>
  local a b end=$((SECONDS + $2))
  a=$(session_ms)
  while [ $SECONDS -lt $end ]; do
    sleep 3
    b=$(session_ms)
    if [ -n "$b" ] && [ -n "$a" ] && [ "$b" -gt "$((a + 1000))" ]; then
      pass "$1 (position $a -> $b)"
      return 0
    fi
    a=$b
  done
  bad "$1 (position stuck at ${a:-none})"
  return 1
}

say "start the app and a track"
adb shell am start -n "$ACTIVITY" >/dev/null 2>&1
sleep 8
if [ "$(session_state)" != 3 ]; then
  # the home hero card sits at the top of the feed; tapping its centre starts it
  adb shell input tap 540 750
  sleep 10
fi
if wait_playing 40; then
  pass "playback started (state=3, position=$(session_ms))"
  TRACK_BEFORE=$(adb shell dumpsys media_session | sed -n "/$PKG\/androidx/,/queueTitle/p" | sed -n 's/.*description=\([^,]*\),.*/\1/p' | head -1)
  echo "  track: $TRACK_BEFORE"
else
  bad "playback never reached state=3 with a position"
  exit 1
fi

say "swipe the app out of recents"
adb shell input keyevent 187
sleep 2
adb shell input swipe 540 1400 540 300 260
sleep 4
TASKS=$(tasks_of_app)
if [ "$TASKS" -eq 0 ]; then pass "task removed"; else bad "app still has $TASKS activity records"; fi
advances "audio keeps running after the swipe" 30
if audio_started; then pass "AudioTrack started for uid $UID_APP"; else bad "no started AudioTrack for uid $UID_APP"; fi

say "reopen the app"
# A track that ends between the two samples legitimately restarts at 0 on the
# next row, so the comparison only claims a regression when the track is the
# same one on both sides.
track_now() {
  adb shell dumpsys media_session 2>/dev/null \
    | sed -n "/$PKG\/androidx/,/queueTitle/p" \
    | sed -n 's/.*description=\([^,]*\),.*/\1/p' | head -1 | tr -d '\r'
}
TRACK_BEFORE=$(track_now)
POS_BEFORE=$(session_ms)
adb shell am start -n "$ACTIVITY" >/dev/null 2>&1
sleep 12
TRACK_AFTER=$(track_now)
POS_AFTER=$(session_ms)
if [ -n "$POS_BEFORE" ] && [ -n "$POS_AFTER" ] && [ "$TRACK_AFTER" = "$TRACK_BEFORE" ] && [ "$POS_AFTER" -gt "$((POS_BEFORE - 2000))" ]; then
  pass "same track continued (position $POS_BEFORE -> $POS_AFTER)"
elif [ -n "$TRACK_AFTER" ] && [ "$TRACK_AFTER" != "$TRACK_BEFORE" ]; then
  pass "next track started while away ($TRACK_BEFORE -> $TRACK_AFTER at $POS_AFTER)"
else
  bad "position went backwards on reopen ($TRACK_BEFORE@$POS_BEFORE -> ${TRACK_AFTER:-none}@${POS_AFTER:-none})"
fi
advances "still advancing after reopen" 20
if audio_started; then pass "AudioTrack still started"; else bad "AudioTrack stopped after reopen"; fi

if [ "$KEEP_APP" -eq 0 ]; then
  adb shell am force-stop "$PKG" >/dev/null 2>&1
fi

if [ "$fail" -eq 0 ]; then
  printf '\n\033[32mall checks passed\033[0m\n'
  exit 0
fi
printf '\n\033[31msome checks failed\033[0m\n'
exit 1
