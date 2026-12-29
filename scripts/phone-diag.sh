#!/usr/bin/env bash
# Measures how evenly frames reach the phone's screen for 30 seconds while you play.
# It changes no phone settings; Android's frame statistics are switched on for the test and off again after it.
# Usage: bash scripts/phone-diag.sh app     (game opened from the app)
#        bash scripts/phone-diag.sh pc      (game opened from the PC address)
cd "$(dirname "$0")/.." || exit 1
LABEL="$(printf '%s' "${1:-test}" | tr -cd 'a-zA-Z0-9_-')"
OUT="phone-diag-$LABEL.log"
if ! adb get-state >/dev/null 2>&1; then echo "Phone not found. Connect it by USB and allow USB debugging."; exit 1; fi
stats() { adb shell "dumpsys SurfaceFlinger --timestats $1"; }
trap 'stats -disable >/dev/null 2>&1' EXIT
echo "Be INSIDE a running match now, opened from: $LABEL. Recording starts in 10 seconds."
sleep 10
echo "Recording 30 seconds. Keep moving and shooting, do not leave the game..."
{
  echo "label=$LABEL"
  stats -disable; stats -clear; stats -enable
  for i in 1 2 3 4 5; do
    sleep 5
    echo "=== sample $i"
    adb shell 'dumpsys window 2>/dev/null | grep mCurrentFocus | head -1
      dumpsys SurfaceFlinger 2>/dev/null | grep renderRate | head -1
      dumpsys battery | grep temperature
      cat /sys/devices/system/cpu/cpufreq/policy*/scaling_cur_freq 2>/dev/null | tr "\n" " "; echo
      top -b -n 1 -q -m 10 -s 1 -o %CPU,NAME 2>&1 | head -12'
  done
  echo "=== frames"
  stats "-dump -maxlayers 12"
} > "$OUT" 2>&1
echo "Done: $OUT"
